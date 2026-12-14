import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from app.application.dtos.agents import RegisterAgentInput
from app.application.dtos.exam_pipeline import (
    CreateSessionInput,
    DeployPolicyInput,
    StartSessionInput,
    SubmitPreflightInput,
)
from app.application.dtos.gateways import BindAgentToGatewayInput, RegisterGatewayInput
from app.application.use_cases.exam_sessions.pipeline import ExamPipelineService
from app.application.use_cases.policies.management import AcknowledgeCommand, GetPendingCommands
from app.config import Settings
from app.domain.entities.exam_session import PreflightCheck
from app.domain.entities.operations import COMMAND_TTL
from app.domain.value_objects.enums import CommandStatus, SessionState
from app.infrastructure.di.container import build_container
from app.main import create_app
from app.presentation.api.routers.gateways import _handle_gateway_message, _route_pending_commands
from fastapi.testclient import TestClient

from apps.api.test.integration.test_session_management_api import (
    _apply_policy,
    _create_management_session,
    _register_agent,
)
from apps.gateway.app.application.routing import GatewayRouter
from apps.gateway.app.connections import AgentConnectionManager
from apps.gateway.app.presence import PresenceStore
from contracts.v2 import Ack, AckStatus, AgentHello, Command, CommandType
from contracts.v2.gateway import GatewayEnvelope, GatewayMessageType


def test_gateway_acknowledges_own_commands_and_renews_restore_after_agent_reconnect(tmp_path):
    now = datetime.now(UTC)

    def clock():
        return now

    container = build_container(Settings(tmp_path / "gateway-lifecycle.db"))
    uow_factory = container.database.unit_of_work
    service = ExamPipelineService(uow_factory, clock=clock)
    container = replace(
        container,
        pipeline_service=service,
        get_pending_commands=GetPendingCommands(uow_factory, clock=clock),
        acknowledge_command=AcknowledgeCommand(uow_factory, clock=clock),
    )
    gateway_id, agent_id = "GW-A", "PC01"
    container.register_gateway(RegisterGatewayInput(gateway_id, "LAB-A", "1"))
    container.register_agent(RegisterAgentInput(agent_id, "PC01", "192.0.2.1", "1"))
    container.bind_agent_to_gateway(BindAgentToGatewayInput(agent_id, gateway_id))
    session = service.create_session(
        CreateSessionInput("Exam", "LAB-A", gateway_id, [agent_id], "me")
    )
    deployed = service.deploy_policy(DeployPolicyInput(session.id, "LOCKDOWN", {}, "me"))
    # Commands are stamped at deploy time, which follows initial setup.
    now = datetime.now(UTC)

    class Uplink:
        async def send(self, envelope):
            await _handle_gateway_message(gateway_id, envelope, container)

    class AgentSocket:
        last_command: Command | None = None

        async def send_text(self, raw):
            envelope = GatewayEnvelope.model_validate_json(raw)
            if envelope.message_type == GatewayMessageType.COMMAND:
                self.last_command = Command.model_validate(envelope.payload)

    connections = AgentConnectionManager()
    gateway = GatewayRouter(gateway_id, connections, PresenceStore(), Uplink())

    class Registry:
        async def send(self, target, raw):
            assert target == gateway_id
            await gateway.route_backend(GatewayEnvelope.model_validate_json(raw))

    async def ack_agent(command: Command):
        ack = Ack(
            protocol_version=2,
            ack_id=f"ack_{command.command_id}",
            command_id=command.command_id,
            status=AckStatus.SUCCEEDED,
            applied_hash=command.policy_hash,
            service_version="1",
            occurred_at=now,
            correlation_id=command.correlation_id,
        )
        await gateway.route_agent(agent_id, GatewayEnvelope(
            protocol_version=2,
            message_type=GatewayMessageType.ACK,
            message_id=ack.ack_id,
            correlation_id=ack.correlation_id,
            source_id=agent_id,
            target_id="backend",
            payload=ack.model_dump(mode="json"),
        ))

    async def scenario():
        nonlocal now
        socket = AgentSocket()
        await connections.connect(agent_id, socket)
        await _route_pending_commands(gateway_id, container, Registry())
        current = service.get_session(session.id)
        assert current.gateway_policy_hash == deployed.policy.policy_hash
        assert current.state == SessionState.DEPLOYING
        assert socket.last_command.command_type == CommandType.APPLY_POLICY
        await ack_agent(socket.last_command)
        service.submit_preflight(
            SubmitPreflightInput(session.id, agent_id, [PreflightCheck("ok", True)])
        )
        started = service.start_session(StartSessionInput(session.id, "me"))
        assert started.state == SessionState.RUNNING

        await connections.disconnect(agent_id, socket)
        assert service.finish_session(session.id, "me").state == SessionState.RESTORING
        await _route_pending_commands(gateway_id, container, Registry())
        current = service.get_session(session.id)
        assert current.gateway_restored and not current.workstations[agent_id].restored
        with uow_factory() as uow:
            original = uow.commands.list_for_target(agent_id)[0]

        now += COMMAND_TTL + timedelta(seconds=1)
        await connections.connect(agent_id, socket)
        hello = AgentHello(
            protocol_version=2, agent_id=agent_id, hostname=agent_id,
            ip_address="192.0.2.1", agent_version="1",
        )
        await gateway.agent_connected(hello)
        service.finish_session(session.id, "me")  # An additional manual retry is idempotent.
        await _route_pending_commands(gateway_id, container, Registry())
        assert socket.last_command.command_type == CommandType.RESTORE_BASELINE
        assert socket.last_command.command_id != original.id
        assert socket.last_command.deadline > now
        assert socket.last_command.policy_hash == deployed.policy.policy_hash
        await ack_agent(socket.last_command)
        assert service.finish_session(session.id, "me").state == SessionState.NORMAL
        with uow_factory() as uow:
            assert uow.commands.get(original.id).status == CommandStatus.TIMED_OUT
            assert not uow.commands.list_for_target(agent_id)

    asyncio.run(scenario())


def test_managed_policy_edit_supersedes_previous_commands_and_requires_new_ack(tmp_path):
    with TestClient(create_app(tmp_path / "managed-policy.db")) as client:
        _register_agent(client, "PC01", "DESKTOP-ALPHA", "192.0.2.1")
        session = _create_management_session(client)
        session_id = session["id"]
        session_path = f"/api/v1/sessions/{session_id}"
        pending_path = "/api/v1/agents/PC01/commands"
        first = client.get(pending_path).json()[0]

        changed = client.post(f"{session_path}/policy/deploy", json={
            "profile": "CUSTOM",
            "rules": {"network": {"blocked_domains": ["example.invalid"]}},
        })
        assert changed.status_code == 200, changed.text
        assert changed.json()["policy"]["version"] == 2
        stale_ack = client.post(f"/api/v1/commands/{first['id']}/acknowledge", json={
            "success": False, "error": "previous execution finished late", "actor": "PC01",
        })
        assert stale_ack.status_code == 409
        _apply_policy(client)
        assert client.patch(f"{session_path}/status", json={"status": "READY"}).status_code == 200

        changed = client.post(f"{session_path}/policy/deploy", json={
            "profile": "CUSTOM",
            "rules": {"network": {"blocked_domains": ["another.invalid"]}},
        })
        assert changed.status_code == 200, changed.text
        assert changed.json()["state"] == "CREATED"
        assert changed.json()["workstations"]["PC01"]["actual_policy_hash"] is None
        assert client.patch(f"{session_path}/status", json={"status": "READY"}).status_code == 409
        _apply_policy(client)
        assert client.patch(f"{session_path}/status", json={"status": "READY"}).status_code == 200
