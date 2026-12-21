from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from app.application.security_audit import SecurityAuditService
from app.application.use_cases.agents.management import (
    HeartbeatAgent,
    ListAgents,
    RegisterAgent,
)
from app.application.use_cases.exam_sessions.management import (
    CreateExamSession,
    GetExamSession,
    ListExamSessions,
    UpdateExamSessionStatus,
)
from app.application.use_cases.exam_sessions.pipeline import ExamPipelineService
from app.application.use_cases.gateways.management import (
    BindAgentToGateway,
    ListAgentsForGateway,
    ListGateways,
    RecordGatewayDeliveryFailure,
    RegisterGateway,
    ResolveGatewayForAgent,
    UpdateGatewayHealth,
)
from app.application.use_cases.policies.management import (
    AcknowledgeCommand,
    CreatePolicyProfile,
    DeletePolicyProfile,
    GetPendingCommands,
    ListPolicyProfiles,
    ListTargetCommands,
    UpdatePolicyProfile,
)
from app.application.use_cases.users.management import (
    AssignSessionExaminers,
    CreateUser,
    ListUsers,
    UpdateUser,
    ensure_bootstrap_user,
)
from app.config import Settings
from app.infrastructure.persistence.database import SqliteDatabase
from app.infrastructure.persistence.postgres import PostgresDatabase
from app.infrastructure.security import hash_password


@dataclass(frozen=True, slots=True)
class Container:
    database: SqliteDatabase | PostgresDatabase
    pipeline_service: ExamPipelineService
    register_agent: RegisterAgent
    heartbeat_agent: HeartbeatAgent
    list_agents: ListAgents
    create_exam_session: CreateExamSession
    get_exam_session: GetExamSession
    list_exam_sessions: ListExamSessions
    update_exam_session_status: UpdateExamSessionStatus
    list_policy_profiles: ListPolicyProfiles
    create_policy_profile: CreatePolicyProfile
    update_policy_profile: UpdatePolicyProfile
    delete_policy_profile: DeletePolicyProfile
    list_target_commands: ListTargetCommands
    get_pending_commands: GetPendingCommands
    acknowledge_command: AcknowledgeCommand
    register_gateway: RegisterGateway
    update_gateway_health: UpdateGatewayHealth
    bind_agent_to_gateway: BindAgentToGateway
    resolve_gateway_for_agent: ResolveGatewayForAgent
    list_agents_for_gateway: ListAgentsForGateway
    list_gateways: ListGateways
    security_audit: SecurityAuditService
    record_gateway_delivery_failure: RecordGatewayDeliveryFailure
    create_user: CreateUser
    list_users: ListUsers
    update_user: UpdateUser
    assign_session_examiners: AssignSessionExaminers


def build_container(settings: Settings) -> Container:
    if settings.database_url:
        database = PostgresDatabase(settings.database_url)
        database.require_schema()
    else:
        database = SqliteDatabase(settings.database_path)
        database.initialize()
    ensure_bootstrap_user(
        database.unit_of_work,
        username=settings.examiner_username,
        password_hash=settings.examiner_password_hash,
        role=settings.examiner_role,
    )
    return Container(
        database=database,
        pipeline_service=ExamPipelineService(database.unit_of_work),
        register_agent=RegisterAgent(database.unit_of_work),
        heartbeat_agent=HeartbeatAgent(database.unit_of_work),
        list_agents=ListAgents(database.unit_of_work),
        create_exam_session=CreateExamSession(database.unit_of_work),
        get_exam_session=GetExamSession(database.unit_of_work),
        list_exam_sessions=ListExamSessions(database.unit_of_work),
        update_exam_session_status=UpdateExamSessionStatus(database.unit_of_work),
        list_policy_profiles=ListPolicyProfiles(database.unit_of_work),
        create_policy_profile=CreatePolicyProfile(database.unit_of_work),
        update_policy_profile=UpdatePolicyProfile(database.unit_of_work),
        delete_policy_profile=DeletePolicyProfile(database.unit_of_work),
        list_target_commands=ListTargetCommands(database.unit_of_work),
        get_pending_commands=GetPendingCommands(database.unit_of_work),
        acknowledge_command=AcknowledgeCommand(database.unit_of_work),
        register_gateway=RegisterGateway(database.unit_of_work),
        update_gateway_health=UpdateGatewayHealth(database.unit_of_work),
        bind_agent_to_gateway=BindAgentToGateway(database.unit_of_work),
        resolve_gateway_for_agent=ResolveGatewayForAgent(database.unit_of_work),
        list_agents_for_gateway=ListAgentsForGateway(database.unit_of_work),
        list_gateways=ListGateways(
            database.unit_of_work,
            offline_timeout=timedelta(seconds=settings.presence_ttl_seconds),
        ),
        security_audit=SecurityAuditService(database.unit_of_work),
        record_gateway_delivery_failure=RecordGatewayDeliveryFailure(database.unit_of_work),
        create_user=CreateUser(database.unit_of_work, hash_password),
        list_users=ListUsers(database.unit_of_work),
        update_user=UpdateUser(database.unit_of_work, hash_password),
        assign_session_examiners=AssignSessionExaminers(database.unit_of_work),
    )
