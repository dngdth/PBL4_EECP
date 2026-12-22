from __future__ import annotations

import queue
import random
import ssl
import threading
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Protocol
from urllib.parse import urlparse

from websockets.exceptions import ConnectionClosed
from websockets.sync.client import connect

from agent.client.infrastructure.event_spool import AgentEventSpool, EventSpoolFullError
from agent.config import HEARTBEAT_INTERVAL_SECONDS
from agent.domain.identity import WorkstationIdentity
from contracts.v2 import (
    Ack,
    AckStatus,
    AgentHello,
    AgentSessionState,
    AgentSessionStateStatus,
    ApplyPolicyPayload,
    Command,
    CommandType,
    ErrorCode,
    Event,
    EventReceipt,
    EventReceiptStatus,
    EventType,
    GatewayEnvelope,
    GatewayMessageType,
    Presence,
    PresenceHealth,
    ServiceHealth,
)
from contracts.v2.screen import ScreenRequest, ScreenResponse, ScreenSessionState


class SyncWebSocket(Protocol):
    def __enter__(self) -> SyncWebSocket: ...
    def __exit__(self, exc_type, exc_value, traceback) -> bool | None: ...
    def send(self, message: str) -> None: ...
    def recv(self, timeout: float | None = None) -> str | bytes: ...


Connector = Callable[..., SyncWebSocket]


class GatewayControlClient:
    """Persistent normal-user Agent control-plane transport through Local Gateway."""

    def __init__(
        self,
        gateway_url: str,
        bootstrap_token: str,
        agent_version: str,
        *,
        event_spool: AgentEventSpool | None = None,
        ca_file: str | None = None,
        allow_plaintext_ws: bool = False,
        reconnect_initial_seconds: float = 1.0,
        reconnect_max_seconds: float = 30.0,
        connector: Connector = connect,
        jitter: Callable[[], float] = random.random,
        log: Callable[[str], None] = print,
    ):
        scheme = urlparse(gateway_url).scheme
        if scheme not in {"ws", "wss"}:
            raise ValueError("Gateway URL must use ws:// or wss://")
        if scheme == "ws" and not allow_plaintext_ws:
            raise ValueError("plaintext ws:// Gateway transport is dev-only")
        if not bootstrap_token:
            raise ValueError("Gateway bootstrap token is required")
        self._gateway_url = gateway_url
        self._bootstrap_token = bootstrap_token
        self._agent_version = agent_version
        self._event_spool = event_spool
        self._ssl_context = (
            ssl.create_default_context(cafile=ca_file)
            if scheme == "wss" and ca_file is not None
            else None
        )
        self._reconnect_initial = reconnect_initial_seconds
        self._reconnect_max = reconnect_max_seconds
        self._connector = connector
        self._jitter = jitter
        self._log = log
        self._identity: WorkstationIdentity | None = None
        self._connected = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._outbound: queue.Queue[GatewayEnvelope] = queue.Queue(maxsize=1000)
        self._pending_outbound: GatewayEnvelope | None = None
        self._enqueued_event_ids: set[str] = set()
        self._commands: queue.Queue[Command] = queue.Queue()
        self._command_index: dict[str, Command] = {}
        self._pending_command_ids: set[str] = set()
        self._last_presence_at = time.monotonic()
        self._active_policy: tuple[str, dict[str, Any]] | None = None
        self._backend_session_status = AgentSessionStateStatus.INACTIVE
        self._state_lock = threading.Lock()
        self._event_sequence = event_spool.max_sequence() if event_spool is not None else 0
        # Unknown until the first valid HEALTH_CHECK completes (never assume HEALTHY on startup).
        self._service_health: ServiceHealth | None = None
        self._service_policy_hash: str | None = None
        self.screen_event_handler: Callable[[Event], str | None] | None = None
        self.screen_request_handler: Callable[[ScreenRequest], None] | None = None
        self.screen_session_handler: Callable[[ScreenSessionState], None] | None = None
        self._screen_session_observed_at: datetime | None = None

    def send_screen_response(self, response: ScreenResponse) -> None:
        self._queue(
            GatewayMessageType.SCREEN_RESPONSE, response.request_id,
            response.model_dump(mode="json", exclude_none=True),
            correlation_id=response.request_id,
        )

    def register(self, identity: WorkstationIdentity) -> None:
        self._identity = identity
        self._enqueue_pending_spool()
        if self._thread is None or not self._thread.is_alive():
            self._stop.clear()
            self._thread = threading.Thread(
                target=self._run,
                name="eecp-agent-gateway",
                daemon=True,
            )
            self._thread.start()
        if not self._connected.wait(timeout=5.0):
            raise OSError("Local Gateway is unavailable")

    def heartbeat(self, agent_id: str) -> None:
        self._require_identity(agent_id)
        if not self._connected.is_set():
            raise OSError("Local Gateway connection is unavailable")
        presence = Presence(
            screen_capture_supported=self.screen_session_handler is not None,
            protocol_version=2,
            agent_id=agent_id,
            last_seen=datetime.now(UTC),
            health=(
                PresenceHealth.DEGRADED
                if self._service_health in {ServiceHealth.DEGRADED, ServiceHealth.UNAVAILABLE}
                else PresenceHealth.ONLINE
            ),
            active_policy_hash=self._service_policy_hash,
            service_health=self._service_health,
            agent_version=self._agent_version,
        )
        self._queue(
            GatewayMessageType.PRESENCE,
            f"presence_{agent_id}_{int(presence.last_seen.timestamp() * 1000)}",
            presence.model_dump(mode="json", exclude_none=True),
        )
        self._last_presence_at = time.monotonic()

    def pending_commands(self, agent_id: str) -> list[dict[str, Any]]:
        self._require_identity(agent_id)
        values: list[dict[str, Any]] = []
        while True:
            try:
                command = self._commands.get_nowait()
            except queue.Empty:
                return values
            values.append(_legacy_command(command))

    def acknowledge_command(
        self,
        command_id: str,
        *,
        success: bool,
        policy_hash: str | None = None,
        error: str | None = None,
        actor: str,
        service_version: str | None = None,
    ) -> None:
        self._require_identity(actor)
        command = self._command_index.get(command_id)
        correlation_id = command.correlation_id if command else command_id
        ack = Ack(
            protocol_version=2,
            ack_id=f"ack_{command_id}",
            command_id=command_id,
            status=AckStatus.SUCCEEDED if success else AckStatus.FAILED,
            applied_hash=policy_hash,
            service_version=service_version or self._agent_version,
            error_code=None if success else ErrorCode.EXECUTION_FAILED,
            error_message=None if success else error or "execution failed",
            occurred_at=datetime.now(UTC),
            correlation_id=correlation_id,
        )
        if success and command is not None:
            with self._state_lock:
                if command.command_type == CommandType.APPLY_POLICY:
                    payload = command.payload
                    if isinstance(payload, ApplyPolicyPayload):
                        policy = payload.policy
                        self._active_policy = (
                            command.session_id,
                            {
                                "format": "eecp-policy/v1",
                                "policy_hash": policy.policy_hash,
                                "version": policy.policy_version,
                                "profile": policy.policy_id,
                                "rules": policy.rules.model_dump(
                                    mode="json", exclude_none=True
                                ),
                                "signature": policy.signature,
                            },
                        )
                elif command.command_type == CommandType.RESTORE_BASELINE:
                    self._active_policy = None
        self._queue(
            GatewayMessageType.ACK,
            ack.ack_id,
            ack.model_dump(mode="json", exclude_none=True),
            correlation_id=correlation_id,
        )
        with self._state_lock:
            self._pending_command_ids.discard(command_id)

    def active_policy(self, agent_id: str) -> tuple[str, dict[str, Any]] | None:
        self._require_identity(agent_id)
        with self._state_lock:
            return self._active_policy

    def report_policy_violation(
        self, session_id: str, agent_id: str, destination: str
    ) -> None:
        self.report_event(
            session_id,
            agent_id,
            EventType.POLICY_VIOLATION,
            {
                "severity": "WARNING",
                "category": "PROHIBITED_WEBSITE",
                "action": "BLOCKED",
                "destination": destination,
                "source": "agent-loopback-monitor",
            },
        )

    def report_event(
        self,
        session_id: str,
        agent_id: str,
        event_type: EventType,
        payload: dict[str, Any],
        *,
        event_id: str | None = None,
        occurred_at: datetime | None = None,
        correlation_id: str | None = None,
    ) -> None:
        self._require_identity(agent_id)
        event_id = event_id or f"evt_{uuid.uuid4().hex}"
        if event_id in self._enqueued_event_ids or (
            self._event_spool is not None and self._event_spool.has(event_id)
        ):
            self._enqueue_pending_spool()
            return
        with self._state_lock:
            self._event_sequence += 1
            sequence = self._event_sequence
        event = Event(
            protocol_version=2,
            event_id=event_id,
            session_id=session_id,
            agent_id=agent_id,
            event_type=event_type,
            occurred_at=occurred_at or datetime.now(UTC),
            sequence=sequence,
            payload=payload,
            correlation_id=correlation_id or f"event_{session_id}",
        )
        if self.screen_event_handler is not None:
            try:
                evidence_id = self.screen_event_handler(event)
                if evidence_id:
                    event = Event.model_validate({
                        **event.model_dump(),
                        "payload": {**event.payload, "evidence_id": evidence_id},
                    })
            except Exception as exc:
                self._log(f"event=SCREEN_EVIDENCE_ERROR error_type={type(exc).__name__}")
        envelope = GatewayEnvelope(
            protocol_version=2,
            message_type=GatewayMessageType.EVENT,
            message_id=event.event_id,
            correlation_id=event.correlation_id or event.event_id,
            source_id=agent_id,
            target_id="backend",
            payload=event.model_dump(mode="json", exclude_none=True),
        )
        if self._event_spool is not None:
            try:
                self._event_spool.record(envelope)
            except EventSpoolFullError as exc:
                self.set_service_health(ServiceHealth.DEGRADED, self._service_policy_hash)
                raise OSError("Agent event spool is full; message was not retained") from exc
        self._log(
            "event=EVENT_CREATED "
            f"event_id={event.event_id} correlation_id={event.correlation_id} "
            f"session_id={session_id} event_type={event_type.value}"
        )
        if event.event_id not in self._enqueued_event_ids:
            try:
                self._queue(
                    GatewayMessageType.EVENT,
                    event.event_id,
                    event.model_dump(mode="json", exclude_none=True),
                    correlation_id=event.correlation_id or event.event_id,
                )
            except Exception:
                self._enqueued_event_ids.discard(event.event_id)
                raise

    def set_service_health(
        self, service_health: ServiceHealth | None, active_policy_hash: str | None
    ) -> None:
        with self._state_lock:
            self._service_health = service_health
            self._service_policy_hash = active_policy_hash

    def close(self) -> None:
        self._stop.set()
        self._connected.clear()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def _run(self) -> None:
        delay = self._reconnect_initial
        while not self._stop.is_set():
            try:
                connection_options = {
                    "additional_headers": {
                        "Authorization": f"Bearer {self._bootstrap_token}"
                    },
                    "open_timeout": 5,
                }
                if self._ssl_context is not None:
                    connection_options["ssl"] = self._ssl_context
                with self._connector(
                    self._gateway_url,
                    **connection_options,
                ) as websocket:
                    websocket.send(self._hello().to_json())
                    self._connected.set()
                    self._enqueue_pending_spool()
                    delay = self._reconnect_initial
                    while not self._stop.is_set():
                        if time.monotonic() - self._last_presence_at >= HEARTBEAT_INTERVAL_SECONDS:
                            self.heartbeat(self._identity.agent_id)
                        self._flush_outbound(websocket)
                        try:
                            message = websocket.recv(timeout=0.1)
                        except TimeoutError:
                            continue
                        self._receive(message)
            except (ConnectionClosed, OSError, TimeoutError, ValueError) as exc:
                self._connected.clear()
                self._enqueued_event_ids.clear()
                self._log(
                    "event=GATEWAY_CONNECTION_INTERRUPTED "
                    f"error_type={type(exc).__name__}"
                )
                wait = min(self._reconnect_max, delay * (1 + 0.25 * self._jitter()))
                self._stop.wait(wait)
                delay = min(self._reconnect_max, delay * 2)
        self._connected.clear()

    def _hello(self) -> GatewayEnvelope:
        if self._identity is None:
            raise ValueError("Agent identity is unavailable")
        hello = AgentHello(
            protocol_version=2,
            agent_id=self._identity.agent_id,
            hostname=self._identity.hostname,
            ip_address=self._identity.ip_address,
            agent_version=self._identity.agent_version,
        )
        return GatewayEnvelope(
            protocol_version=2,
            message_type=GatewayMessageType.AGENT_HELLO,
            message_id=f"hello_{hello.agent_id}",
            correlation_id=f"hello_{hello.agent_id}",
            source_id=hello.agent_id,
            target_id="gateway",
            payload=hello.model_dump(mode="json"),
        )

    def _flush_outbound(self, websocket: SyncWebSocket) -> None:
        self._enqueue_pending_spool()
        while True:
            envelope = self._pending_outbound
            if envelope is None:
                try:
                    envelope = self._outbound.get_nowait()
                except queue.Empty:
                    return
                self._pending_outbound = envelope
            websocket.send(envelope.to_json())
            self._pending_outbound = None
            if envelope.message_type == GatewayMessageType.EVENT:
                self._log(
                    "event=EVENT_SENT "
                    f"event_id={envelope.message_id} "
                    f"correlation_id={envelope.correlation_id}"
                )

    def _receive(self, raw: str | bytes) -> None:
        envelope = GatewayEnvelope.model_validate_json(raw)
        if envelope.message_type == GatewayMessageType.SCREEN_SESSION_STATE:
            state = ScreenSessionState.model_validate(envelope.payload)
            if (
                self._identity is None or envelope.source_id != "backend"
                or envelope.target_id != self._identity.agent_id
                or state.agent_id != self._identity.agent_id
            ):
                raise ValueError("screen session state identity mismatch")
            if self._screen_session_observed_at is None or (
                state.observed_at >= self._screen_session_observed_at
            ):
                self._screen_session_observed_at = state.observed_at
                if self.screen_session_handler is not None:
                    self.screen_session_handler(state)
            return
        if envelope.message_type == GatewayMessageType.SCREEN_REQUEST:
            request = ScreenRequest.model_validate(envelope.payload)
            if (
                self._identity is None or envelope.source_id != "backend"
                or envelope.target_id != self._identity.agent_id
                or request.agent_id != self._identity.agent_id
                or envelope.correlation_id != request.request_id
            ):
                raise ValueError("screen request identity mismatch")
            if self.screen_request_handler is not None:
                self.screen_request_handler(request)
            return
        if envelope.message_type == GatewayMessageType.AGENT_SESSION_STATE:
            state = AgentSessionState.model_validate(envelope.payload)
            if (
                self._identity is None
                or envelope.source_id != "backend"
                or envelope.target_id != self._identity.agent_id
                or state.agent_id != self._identity.agent_id
            ):
                raise ValueError("Backend Agent session state identity mismatch")
            with self._state_lock:
                self._backend_session_status = state.status
                self._active_policy = (
                    (state.session_id, dict(state.policy))
                    if state.status == AgentSessionStateStatus.ACTIVE
                    and state.session_id is not None
                    and state.policy is not None
                    else None
                )
            self._log(
                "event=AGENT_SESSION_STATE_SYNCED "
                f"agent_id={state.agent_id} status={state.status.value} "
                f"session_id={state.session_id or 'none'}"
            )
            return
        if envelope.message_type == GatewayMessageType.EVENT_RECEIPT:
            receipt = EventReceipt.model_validate(envelope.payload)
            if (
                self._identity is None
                or envelope.target_id != self._identity.agent_id
                or envelope.source_id == self._identity.agent_id
            ):
                raise ValueError("Event receipt identity mismatch")
            if self._event_spool is not None:
                if receipt.status in {
                    EventReceiptStatus.ACCEPTED,
                    EventReceiptStatus.ALREADY_PROCESSED,
                }:
                    self._event_spool.complete(receipt.event_id)
                else:
                    error_code = receipt.error_code or ErrorCode.INTERNAL_ERROR
                    permanent = error_code not in {
                        ErrorCode.INTERNAL_ERROR,
                        ErrorCode.EXECUTION_FAILED,
                    }
                    self._event_spool.reject(
                        receipt.event_id,
                        permanent=permanent,
                        error_code=error_code.value,
                        error_message=receipt.error_message,
                    )
            self._enqueued_event_ids.discard(receipt.event_id)
            self._log(
                "event=EVENT_RECEIPT_PROCESSED "
                f"event_id={receipt.event_id} "
                f"status={receipt.status.value} "
                f"source={envelope.source_id}"
            )
            return
        if envelope.message_type != GatewayMessageType.COMMAND:
            raise ValueError("Gateway sent an unsupported message type")
        command = Command.model_validate(envelope.payload)
        if self._identity is None or command.target_id != self._identity.agent_id:
            raise ValueError("Gateway command target does not match Agent identity")
        if envelope.correlation_id != command.correlation_id:
            raise ValueError("Gateway command correlation does not match payload")
        with self._state_lock:
            previous = self._command_index.get(command.command_id)
            if previous is not None and previous != command:
                raise ValueError("Gateway reused command_id with different content")
            if command.command_id not in self._pending_command_ids:
                self._command_index[command.command_id] = command
                self._pending_command_ids.add(command.command_id)
                self._commands.put_nowait(command)

    def _enqueue_pending_spool(self) -> None:
        if self._event_spool is None or self._identity is None:
            return
        for envelope in self._event_spool.pending():
            if envelope.message_id not in self._enqueued_event_ids:
                try:
                    self._outbound.put_nowait(envelope)
                    self._enqueued_event_ids.add(envelope.message_id)
                except queue.Full:
                    break

    def _queue(
        self,
        message_type: GatewayMessageType,
        message_id: str,
        payload: dict[str, Any],
        *,
        correlation_id: str | None = None,
    ) -> None:
        if self._identity is None:
            raise OSError("Agent is not registered with Local Gateway")
        try:
            self._outbound.put_nowait(
                GatewayEnvelope(
                    protocol_version=2,
                    message_type=message_type,
                    message_id=message_id,
                    correlation_id=correlation_id or message_id,
                    source_id=self._identity.agent_id,
                    target_id="backend",
                    payload=payload,
                )
            )
            if message_type == GatewayMessageType.EVENT:
                self._enqueued_event_ids.add(message_id)
                self._log(
                    "event=EVENT_QUEUED "
                    f"event_id={message_id} "
                    f"correlation_id={correlation_id or message_id}"
                )
        except queue.Full as exc:
            raise OSError("Agent Gateway queue is full; message was not retained") from exc

    def _require_identity(self, agent_id: str) -> None:
        if self._identity is None or self._identity.agent_id != agent_id:
            raise OSError("Agent identity does not match Gateway connection")


def _legacy_command(command: Command) -> dict[str, Any]:
    payload = command.payload
    if isinstance(payload, ApplyPolicyPayload):
        policy = payload.policy
        legacy_payload: dict[str, Any] = {
            "format": "eecp-policy/v1",
            "policy_hash": policy.policy_hash,
            "version": policy.policy_version,
            "profile": policy.policy_id,
            "rules": policy.rules.model_dump(mode="json", exclude_none=True),
            "signature": policy.signature,
            "issued_at": policy.issued_at,
            "expires_at": policy.expires_at,
        }
    else:
        legacy_payload = payload.model_dump(mode="json", exclude_none=True)
        # Restore carries its signed policy hash on the command envelope.
        # The Service request builder reads it from the legacy payload.
        if command.policy_hash is not None:
            legacy_payload["policy_hash"] = command.policy_hash
    return {
        "id": command.command_id,
        "session_id": command.session_id,
        "type": command.command_type.value,
        "payload": legacy_payload,
        "correlation_id": command.correlation_id,
        "target_id": command.target_id,
        "issued_at": command.issued_at,
        "deadline": command.deadline,
        "authorization": command.authorization,
    }
