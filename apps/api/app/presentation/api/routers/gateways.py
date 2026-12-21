from __future__ import annotations

import asyncio
import logging
import os
import secrets
import time
from datetime import UTC, datetime

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect, status
from pydantic import ValidationError

from app.application.dtos.agents import RegisterAgentInput
from app.application.dtos.exam_pipeline import TelemetryInput
from app.application.dtos.gateways import (
    BindAgentToGatewayInput,
    GatewayDeliveryFailureInput,
    RegisterGatewayInput,
)
from app.application.dtos.policies import AcknowledgeCommandInput
from app.application.security import Permission
from app.domain.entities.gateway import GatewayStatus
from app.domain.entities.operations import Command as DomainCommand
from app.domain.exceptions.errors import DomainError
from app.domain.value_objects.enums import SessionState, Severity
from app.infrastructure.security import MachineCredentialRegistry
from app.presentation.api.deps import authorize, deny_scope, scoped_resources
from contracts.v2 import (
    Ack,
    AckStatus,
    AgentHello,
    AgentSessionState,
    AgentSessionStateStatus,
    ApplyPolicyPayload,
    Command,
    CommandType,
    DeliveryFailure,
    ErrorCode,
    Event,
    EventReceipt,
    EventReceiptStatus,
    GatewayEnvelope,
    GatewayHealth,
    GatewayHello,
    GatewayMessageType,
    HealthCheckPayload,
    PolicyEnvelope,
    Presence,
    PresenceHealth,
    RestoreBaselinePayload,
    compute_command_authorization,
    compute_policy_signature,
)

router = APIRouter(prefix="/api/v2/gateways", tags=["gateways"])
logger = logging.getLogger(__name__)


@router.get("")
def list_gateways(request: Request) -> list[dict]:
    authorize(request, Permission.VIEW_AGENT)
    scope = scoped_resources(request)
    values = []
    for gateway in request.app.state.container.list_gateways():
        if scope is not None:
            allowed_agents, allowed_gateways = scope
            bound_ids = {
                binding.agent_id
                for binding in request.app.state.container.list_agents_for_gateway(
                    gateway.id
                )
            }
            if gateway.id not in allowed_gateways and not (bound_ids & allowed_agents):
                continue
        presence = request.app.state.presence.get_gateway(gateway.id) or {}
        values.append(
            {
            "gateway_id": gateway.id,
            "room_id": gateway.room_id,
            "status": gateway.status,
            "version": gateway.version,
            "last_seen": gateway.last_seen,
            "connected_agent_count": gateway.connected_agent_count,
            "backend_uplink_status": gateway.backend_uplink_status,
            "pending_event_count": presence.get("pending_event_count"),
            "oldest_pending_event_age": presence.get("oldest_pending_event_age"),
            "last_flush_success_at": presence.get("last_flush_success_at"),
            "last_flush_error": presence.get("last_flush_error"),
            "buffer_status": presence.get("buffer_status"),
            }
        )
    return values


@router.get("/agents/{agent_id}")
def resolve_agent_gateway(
    agent_id: str, request: Request
) -> dict | None:
    authorize(request, Permission.VIEW_AGENT)
    scope = scoped_resources(request)
    if scope is not None and agent_id.strip() not in scope[0]:
        deny_scope(
            request,
            "AGENT_GATEWAY_BINDING",
            agent_id,
            "agent is outside examiner session scope",
            "AGENT_OUTSIDE_SESSION_SCOPE",
        )
    binding = request.app.state.container.resolve_gateway_for_agent(agent_id)
    if binding is None:
        return None
    return {
        "agent_id": binding.agent_id,
        "gateway_id": binding.gateway_id,
        "bound_at": binding.bound_at,
    }


@router.websocket("/ws/{gateway_id}")
async def gateway_uplink(websocket: WebSocket, gateway_id: str) -> None:
    container = websocket.app.state.container
    configured_token = websocket.app.state.settings.gateway_bootstrap_token
    supplied = websocket.headers.get("authorization", "")
    supplied_secret = supplied[7:] if supplied.startswith("Bearer ") else ""
    credential_config = websocket.app.state.settings.gateway_credentials_json
    credential_registry = MachineCredentialRegistry(credential_config or "{}")
    reason = (
        credential_registry.failure_reason(gateway_id, supplied_secret)
        if credential_config
        else None
        if configured_token and secrets.compare_digest(supplied_secret, configured_token)
        else "INVALID_CREDENTIAL"
    )
    valid = reason is None
    if not valid:
        await asyncio.to_thread(
            container.security_audit.record,
            action="AUTHENTICATION_DENIED",
            actor=gateway_id,
            actor_type="GATEWAY",
            resource_type="GATEWAY_UPLINK",
            resource_id=gateway_id,
            reason_code=reason or "INVALID_CREDENTIAL",
        )
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await websocket.accept()
    registry = websocket.app.state.gateway_connections
    connected = False
    registered = False
    try:
        first = GatewayEnvelope.model_validate_json(await websocket.receive_text())
        if first.message_type != GatewayMessageType.GATEWAY_HELLO:
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
        hello = GatewayHello.model_validate(first.payload)
        if hello.gateway_id != gateway_id or first.source_id != gateway_id:
            await asyncio.to_thread(
                container.security_audit.record,
                action="AUTHENTICATION_DENIED",
                actor=gateway_id,
                actor_type="GATEWAY",
                resource_type="GATEWAY_UPLINK",
                resource_id=gateway_id,
                reason_code="IDENTITY_MISMATCH",
                correlation_id=first.correlation_id,
            )
            await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
            return
        await registry.connect(gateway_id, websocket)
        connected = True
        async with registry.lifecycle_lock(gateway_id):
            if await registry.is_current(gateway_id, websocket):
                await asyncio.to_thread(
                    container.register_gateway,
                    RegisterGatewayInput(gateway_id, hello.room_id, hello.gateway_version),
                )
                registered = True

        last_command_poll = 0.0
        while True:
            should_poll = False
            try:
                raw = await asyncio.wait_for(websocket.receive_text(), timeout=0.2)
                envelope = GatewayEnvelope.model_validate_json(raw)
                response = await _handle_gateway_message(
                    gateway_id,
                    envelope,
                    container,
                    websocket.app.state.presence,
                    getattr(websocket.app.state, "realtime_hub", None),
                    getattr(websocket.app.state, "screen_store", None),
                )
                if response is not None:
                    await websocket.send_text(response.to_json())
                should_poll = time.monotonic() - last_command_poll >= 0.2
            except TimeoutError:
                should_poll = True
            except (DomainError, ValidationError, ValueError):
                await websocket.send_text(
                    _error_envelope(gateway_id, "invalid Protocol v2 message").to_json()
                )
                should_poll = time.monotonic() - last_command_poll >= 0.2
            if should_poll:
                await _route_pending_commands(gateway_id, container, registry)
                last_command_poll = time.monotonic()
    except (ValidationError, ValueError):
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
    except WebSocketDisconnect:
        pass
    finally:
        if connected:
            removed = await registry.disconnect(gateway_id, websocket)
            if removed and registered:
                async with registry.lifecycle_lock(gateway_id):
                    # Re-check under lifecycle_lock so a delayed old disconnect cannot
                    # overwrite a newer reconnect's ONLINE state in the database.
                    if not await registry.is_connected(gateway_id):
                        await asyncio.to_thread(
                            container.update_gateway_health, gateway_id, online=False
                        )


async def _handle_gateway_message(
    gateway_id: str,
    envelope: GatewayEnvelope,
    container,
    presence_store=None,
    realtime_hub=None,
    screen_store=None,
) -> GatewayEnvelope | None:
    if envelope.message_type == GatewayMessageType.SCREEN_RESPONSE:
        from contracts.v2.screen import ScreenResponse

        response = ScreenResponse.model_validate(envelope.payload)

        def _validate_screen_response() -> None:
            binding = container.resolve_gateway_for_agent(response.agent_id)
            if (screen_store is None or binding is None or binding.gateway_id != gateway_id
                    or envelope.source_id != response.agent_id
                    or envelope.correlation_id != response.request_id):
                raise ValueError("screenshot response Gateway/Agent identity mismatch")
            with container.database.unit_of_work() as uow:
                session = uow.sessions.get(response.session_id)
                if response.agent_id not in session.workstations:
                    raise ValueError("screenshot response is outside Agent session")

        await asyncio.to_thread(_validate_screen_response)
        await asyncio.to_thread(screen_store.save_response, response)
        if realtime_hub is not None:
            await realtime_hub.publish_change(
                method="PATCH",
                path=f"/api/v1/sessions/{response.session_id}/screen",
                session_id=response.session_id,
                resource="sessions",
                resource_id=response.session_id,
            )
        return None
    if envelope.message_type == GatewayMessageType.GATEWAY_HEALTH:
        health = GatewayHealth.model_validate(envelope.payload)
        if health.gateway_id != gateway_id or envelope.source_id != gateway_id:
            raise ValueError("gateway identity mismatch")

        def _persist_gateway_health() -> None:
            container.update_gateway_health(
                gateway_id,
                connected_agent_count=health.connected_agent_count,
                backend_uplink_status=GatewayStatus(health.backend_uplink_status.value),
                status=GatewayStatus(health.status.value),
            )
            if presence_store is not None:
                presence_store.set_gateway(gateway_id, health.model_dump(mode="json"))

        await asyncio.to_thread(_persist_gateway_health)
        return

    if envelope.message_type == GatewayMessageType.SECURITY_AUDIT:
        if envelope.source_id != gateway_id:
            raise ValueError("security audit source is not the authenticated Gateway")
        payload = envelope.payload
        await asyncio.to_thread(
            container.security_audit.record,
            action="AUTHENTICATION_DENIED",
            actor=str(payload.get("actor_id", "unknown-agent")),
            actor_type="AGENT",
            resource_type="AGENT_SOCKET",
            resource_id=str(payload.get("actor_id", "unknown-agent")),
            reason_code=str(payload.get("reason_code", "INVALID_CREDENTIAL"))[:128],
            correlation_id=envelope.correlation_id,
        )
        return

    if envelope.message_type == GatewayMessageType.AGENT_HELLO:
        hello = AgentHello.model_validate(envelope.payload)
        if envelope.source_id != hello.agent_id:
            raise ValueError("agent identity mismatch")

        def _register_agent_hello() -> AgentSessionState:
            container.register_agent(
                RegisterAgentInput(
                    hello.agent_id,
                    hello.hostname,
                    hello.ip_address,
                    hello.agent_version,
                )
            )
            container.bind_agent_to_gateway(
                BindAgentToGatewayInput(hello.agent_id, gateway_id)
            )
            return _agent_session_state(container, hello.agent_id)

        state = await asyncio.to_thread(_register_agent_hello)
        if realtime_hub is not None:
            await realtime_hub.publish_change(method="POST", path="/api/v1/agents")
        if state.status == AgentSessionStateStatus.ACTIVE:
            return GatewayEnvelope(
                protocol_version=2,
                message_type=GatewayMessageType.AGENT_SESSION_STATE,
                message_id=f"session-state_{hello.agent_id}",
                correlation_id=f"session-state_{hello.agent_id}",
                source_id="backend",
                target_id=hello.agent_id,
                payload=state.model_dump(mode="json", exclude_none=True),
            )
        return

    if envelope.message_type == GatewayMessageType.DELIVERY_FAILURE:
        if envelope.source_id != gateway_id or envelope.target_id != "backend":
            raise ValueError("delivery failure source is not the authenticated Gateway")
        failure = DeliveryFailure.model_validate(envelope.payload)
        await asyncio.to_thread(
            container.record_gateway_delivery_failure,
            GatewayDeliveryFailureInput(
                gateway_id=gateway_id,
                agent_id=failure.agent_id,
                command_id=failure.command_id,
                correlation_id=envelope.correlation_id,
                reason=failure.reason,
            ),
        )
        if realtime_hub is not None:
            await realtime_hub.publish_change(method="POST", path="/api/v1/commands")
        return

    binding = await asyncio.to_thread(container.resolve_gateway_for_agent, envelope.source_id)
    if binding is None or binding.gateway_id != gateway_id:
        raise ValueError("agent is not bound to this gateway")

    if envelope.message_type == GatewayMessageType.PRESENCE:
        presence = Presence.model_validate(envelope.payload)
        if presence.agent_id != envelope.source_id:
            raise ValueError("presence identity mismatch")

        def _persist_presence() -> AgentSessionState | None:
            if presence.health == PresenceHealth.ONLINE:
                container.heartbeat_agent(presence.agent_id)
            if presence_store is not None:
                presence_store.set_agent(
                    presence.agent_id, presence.model_dump(mode="json", exclude_none=True)
                )
            if presence.screen_capture_supported:
                return _agent_session_state(container, presence.agent_id)
            return None

        session_state = await asyncio.to_thread(_persist_presence)
        if realtime_hub is not None:
            await realtime_hub.publish_change(method="PATCH", path="/api/v1/agents")
        if presence.screen_capture_supported and session_state is not None:
            from contracts.v2.screen import ScreenSessionState

            screen_state = ScreenSessionState(
                protocol_version=2, agent_id=presence.agent_id,
                session_id=session_state.session_id, observed_at=datetime.now(UTC),
            )
            return GatewayEnvelope(
                protocol_version=2, message_type=GatewayMessageType.SCREEN_SESSION_STATE,
                message_id=f"screen-session_{presence.agent_id}",
                correlation_id=f"screen-session_{presence.agent_id}",
                source_id="backend", target_id=presence.agent_id,
                payload=screen_state.model_dump(mode="json", exclude_none=True),
            )
        return

    if envelope.message_type == GatewayMessageType.ACK:
        ack = Ack.model_validate(envelope.payload)
        if envelope.correlation_id != ack.correlation_id:
            raise ValueError("ACK correlation does not match envelope")
        await asyncio.to_thread(
            container.acknowledge_command,
            AcknowledgeCommandInput(
                command_id=ack.command_id,
                success=ack.status == AckStatus.SUCCEEDED,
                policy_hash=ack.applied_hash,
                error=ack.error_message,
                actor=envelope.source_id,
            ),
        )
        if realtime_hub is not None:
            await realtime_hub.publish_change(method="POST", path="/api/v1/commands")
        return

    if envelope.message_type == GatewayMessageType.EVENT:
        event = Event.model_validate(envelope.payload)
        if event.agent_id != envelope.source_id:
            raise ValueError("event identity mismatch")
        details = dict(event.payload)
        if event.sequence is not None:
            details["sequence"] = event.sequence
        try:
            _stored, _incident_id, duplicate = await asyncio.to_thread(
                container.pipeline_service.ingest_protocol_event,
                TelemetryInput(
                    session_id=event.session_id,
                    workstation_id=event.agent_id,
                    event_type=event.event_type.value,
                    severity=Severity(str(details.get("severity", "WARNING"))),
                    category=str(details.get("category", event.event_type.value)),
                    action=str(details.get("action", "OBSERVED")),
                    destination=(
                        str(details["destination"])
                        if details.get("destination") is not None
                        else None
                    ),
                    correlation_id=event.correlation_id,
                    payload=details,
                    event_id=event.event_id,
                    occurred_at=event.occurred_at,
                ),
            )
            if not duplicate and realtime_hub is not None:
                await realtime_hub.publish_change(
                    method="POST",
                    path=f"/api/v1/sessions/{event.session_id}",
                    session_id=event.session_id,
                )
        except DomainError as exc:
            logger.warning(
                "event=EVENT_REJECTED gateway_id=%s agent_id=%s session_id=%s "
                "event_id=%s correlation_id=%s reason=%s",
                gateway_id,
                event.agent_id,
                event.session_id,
                event.event_id,
                event.correlation_id,
                str(exc)[:500],
            )
            return _event_receipt_envelope(
                gateway_id,
                event,
                EventReceiptStatus.REJECTED,
                error_code=ErrorCode.SESSION_MISMATCH,
                error_message=str(exc)[:500],
            )
        status_value = (
            EventReceiptStatus.ALREADY_PROCESSED
            if duplicate
            else EventReceiptStatus.ACCEPTED
        )
        logger.info(
            "event=EVENT_ACCEPTED gateway_id=%s agent_id=%s session_id=%s "
            "event_id=%s correlation_id=%s status=%s",
            gateway_id,
            event.agent_id,
            event.session_id,
            event.event_id,
            event.correlation_id,
            status_value.value,
        )
        return _event_receipt_envelope(
            gateway_id,
            event,
            status_value,
        )

    raise ValueError(f"unsupported gateway message: {envelope.message_type}")


def _agent_session_state(container, agent_id: str) -> AgentSessionState:
    with container.database.unit_of_work() as uow:
        running = [
            session
            for session in uow.sessions.list_all()
            if session.state == SessionState.RUNNING and agent_id in session.workstations
        ]
    if not running:
        return AgentSessionState(
            protocol_version=2,
            agent_id=agent_id,
            status=AgentSessionStateStatus.INACTIVE,
            reason="Backend has no RUNNING session for Agent",
        )
    if len(running) != 1:
        return AgentSessionState(
            protocol_version=2,
            agent_id=agent_id,
            status=AgentSessionStateStatus.MISMATCH,
            reason="Backend found multiple RUNNING sessions for Agent",
        )
    session = running[0]
    workstation = session.workstations[agent_id]
    if (
        session.policy is None
        or workstation.actual_policy_hash != session.policy.policy_hash
    ):
        return AgentSessionState(
            protocol_version=2,
            agent_id=agent_id,
            status=AgentSessionStateStatus.MISMATCH,
            reason="RUNNING session has no verified Agent policy acknowledgement",
        )
    policy = session.policy
    return AgentSessionState(
        protocol_version=2,
        agent_id=agent_id,
        status=AgentSessionStateStatus.ACTIVE,
        session_id=session.id,
        policy_hash=policy.policy_hash,
        policy={
            "format": "eecp-policy/v1",
            "policy_hash": policy.policy_hash,
            "version": policy.version,
            "profile": policy.profile,
            "rules": policy.rules,
        },
    )


def _collect_pending_command_envelopes(gateway_id: str, container) -> list[str]:
    from app.application.use_cases.policies.management import _record_timeout

    envelopes: list[str] = []
    at = datetime.now(UTC)
    dirty = False
    with container.database.unit_of_work() as uow:
        bindings = uow.agent_gateway_bindings.list_for_gateway(gateway_id.strip())
        for binding in bindings:
            for domain_command in uow.commands.available_for_target(binding.agent_id, at):
                if domain_command.should_timeout(at):
                    domain_command.time_out()
                    _record_timeout(uow, domain_command)
                    dirty = True
                else:
                    domain_command.deliver(at)
                    uow.commands.save(domain_command)
                    dirty = True
                    command = _to_contract_command(domain_command)
                    envelope = GatewayEnvelope(
                        protocol_version=2,
                        message_type=GatewayMessageType.COMMAND,
                        message_id=f"msg_{command.command_id}",
                        correlation_id=command.correlation_id,
                        source_id=gateway_id,
                        target_id=command.target_id,
                        payload=command.model_dump(mode="json", exclude_none=True),
                    )
                    envelopes.append(envelope.to_json())
        if dirty:
            uow.commit()
    return envelopes


async def _route_pending_commands(gateway_id: str, container, registry) -> None:
    envelopes = await asyncio.to_thread(_collect_pending_command_envelopes, gateway_id, container)
    for raw in envelopes:
        await registry.send(gateway_id, raw)


def _to_contract_command(command: DomainCommand) -> Command:
    operation = CommandType(command.type.value)
    if operation == CommandType.APPLY_POLICY:
        policy = PolicyEnvelope.from_legacy(
            policy_id=str(command.payload["profile"]),
            policy_version=int(command.payload["version"]),
            policy_hash=str(command.payload["policy_hash"]),
            session_id=command.session_id,
            issued_at=command.created_at,
            expires_at=command.expires_at,
            rules=dict(command.payload["rules"]),
        )
        signing_key = os.getenv("EECP_POLICY_SIGNING_KEY", "").strip()
        if signing_key:
            policy = policy.model_copy(
                update={
                    "signature": compute_policy_signature(
                        signing_key,
                        policy.policy_id,
                        policy.policy_version,
                        policy.rules,
                        policy.session_id,
                    )
                }
            )
        payload = ApplyPolicyPayload(policy=policy)
        policy_hash = policy.policy_hash
    elif operation == CommandType.RESTORE_BASELINE:
        payload = RestoreBaselinePayload()
        value = command.payload.get("policy_hash")
        policy_hash = value if isinstance(value, str) else None
    else:
        payload = HealthCheckPayload(nonce=command.id)
        policy_hash = None
    command_fields = {
        "protocol_version": 2,
        "command_id": command.id,
        "operation": operation,
        "session_id": command.session_id,
        "target_id": command.target_id,
        "policy_hash": policy_hash,
        "issued_at": command.created_at,
        "deadline": command.expires_at or command.created_at,
        "correlation_id": command.id,
    }
    command_signing_key = os.getenv("EECP_COMMAND_SIGNING_KEY", "").strip()
    authorization = (
        compute_command_authorization(command_signing_key, **command_fields)
        if command_signing_key and operation != CommandType.HEALTH_CHECK
        else None
    )
    return Command(
        protocol_version=2,
        command_id=command.id,
        command_type=operation,
        target_id=command.target_id,
        session_id=command.session_id,
        issued_at=command.created_at,
        deadline=command.expires_at or command.created_at,
        policy_hash=policy_hash,
        payload=payload,
        correlation_id=command.id,
        authorization=authorization,
    )


def _error_envelope(target_id: str, message: str) -> GatewayEnvelope:
    now = datetime.now(UTC)
    return GatewayEnvelope(
        protocol_version=2,
        message_type=GatewayMessageType.ERROR,
        message_id=f"error_{int(now.timestamp() * 1000)}",
        correlation_id="gateway-error",
        source_id="backend",
        target_id=target_id,
        payload={"message": message},
    )


def _event_receipt_envelope(
    gateway_id: str,
    event: Event,
    receipt_status: EventReceiptStatus,
    *,
    error_code: ErrorCode | None = None,
    error_message: str | None = None,
) -> GatewayEnvelope:
    received_at = datetime.now(UTC)
    receipt = EventReceipt(
        protocol_version=2,
        event_id=event.event_id,
        status=receipt_status,
        received_at=received_at,
        error_code=error_code,
        error_message=error_message,
    )
    return GatewayEnvelope(
        protocol_version=2,
        message_type=GatewayMessageType.EVENT_RECEIPT,
        message_id=f"receipt_{event.event_id}",
        correlation_id=event.correlation_id or event.event_id,
        source_id="backend",
        target_id=gateway_id,
        payload=receipt.model_dump(mode="json", exclude_none=True),
    )
