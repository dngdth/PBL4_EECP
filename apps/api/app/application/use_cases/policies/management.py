from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from app.application.dtos.policies import (
    AcknowledgeCommandInput,
    CreatePolicyProfileInput,
    PolicyProfileDetails,
    UpdatePolicyProfileInput,
)
from app.domain.entities.exam_session import ExamSession
from app.domain.entities.operations import Command
from app.domain.exceptions.errors import (
    ConcurrencyError,
    InvalidStateTransitionError,
    PolicyInUseError,
    PolicyValidationError,
)
from app.domain.interfaces.unit_of_work import UnitOfWork, UnitOfWorkFactory
from app.domain.services.policy_profiles import PolicyProfileDefinition
from app.domain.value_objects.enums import CommandStatus, CommandType, SessionState
from app.domain.value_objects.primitives import utc_now

Clock = Callable[[], datetime]


class ListPolicyProfiles:
    def __init__(self, uow_factory: UnitOfWorkFactory):
        self._uow_factory = uow_factory

    def __call__(self) -> list[PolicyProfileDetails]:
        with self._uow_factory() as uow:
            return [_profile_details(profile) for profile in uow.policy_profiles.list_all()]


class CreatePolicyProfile:
    def __init__(self, uow_factory: UnitOfWorkFactory):
        self._uow_factory = uow_factory

    def __call__(self, data: CreatePolicyProfileInput) -> PolicyProfileDetails:
        profile = PolicyProfileDefinition(
            id=data.id,
            label=data.label,
            description=data.description,
            rules=data.rules,
        )
        with self._uow_factory() as uow:
            if uow.policy_profiles.find(profile.id) is not None:
                raise PolicyValidationError(
                    f"policy profile already exists: {profile.id}"
                )
            uow.policy_profiles.add(profile)
            uow.commit()
        return _profile_details(profile)


class UpdatePolicyProfile:
    def __init__(self, uow_factory: UnitOfWorkFactory):
        self._uow_factory = uow_factory

    def __call__(self, data: UpdatePolicyProfileInput) -> PolicyProfileDetails:
        with self._uow_factory() as uow:
            current = uow.policy_profiles.get(data.id.strip().upper())
            updated = current.editable_copy(
                label=data.label,
                description=data.description,
                rules=data.rules,
            )
            uow.policy_profiles.save(updated)
            uow.commit()
        return _profile_details(updated)


class DeletePolicyProfile:
    def __init__(self, uow_factory: UnitOfWorkFactory):
        self._uow_factory = uow_factory

    def __call__(self, profile_id: str) -> None:
        normalized_id = profile_id.strip().upper()
        with self._uow_factory() as uow:
            profile = uow.policy_profiles.get(normalized_id)
            if profile.is_builtin:
                raise PolicyValidationError("built-in policy profiles cannot be deleted")
            used_by = [
                session.id
                for session in uow.sessions.list_all()
                if session.policy is not None and session.policy.profile == normalized_id
            ]
            if used_by:
                raise PolicyInUseError(
                    f"policy profile is used by sessions: {', '.join(sorted(used_by))}"
                )
            uow.policy_profiles.delete(normalized_id)
            uow.commit()


class ListTargetCommands:
    def __init__(self, uow_factory: UnitOfWorkFactory):
        self._uow_factory = uow_factory

    def __call__(self, target_id: str) -> list[Command]:
        with self._uow_factory() as uow:
            return uow.commands.list_for_target(target_id.strip())


class GetPendingCommands:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock = utc_now):
        self._uow_factory = uow_factory
        self._clock = clock

    def __call__(self, target_id: str, *, gateway_recipient: bool | None = None) -> list[Command]:
        at = self._clock()
        delivered: list[Command] = []
        with self._uow_factory() as uow:
            commands = uow.commands.available_for_target(target_id.strip(), at)
            for command in commands:
                session = None
                if gateway_recipient is not None:
                    session = uow.sessions.get(command.session_id)
                    if (session.gateway_id == command.target_id) != gateway_recipient:
                        continue
                if command.should_timeout(at):
                    command.time_out()
                    _record_timeout(uow, command, session)
                else:
                    command.deliver(at)
                    if uow.commands.save_if_active(command):
                        delivered.append(command)
            uow.commit()
        return delivered

class AcknowledgeCommand:
    """Acknowledge policy commands for either direct or gateway sessions."""

    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock = utc_now):
        self._uow_factory = uow_factory
        self._clock = clock

    def __call__(self, data: AcknowledgeCommandInput) -> ExamSession:
        max_attempts = 5
        for attempt in range(max_attempts):
            try:
                return self._acknowledge_once(data)
            except ConcurrencyError:
                if attempt == max_attempts - 1:
                    raise
                import time
                time.sleep(0.01 * (attempt + 1))
        raise InvalidStateTransitionError("command acknowledgement concurrency retry exhausted")

    def _acknowledge_once(self, data: AcknowledgeCommandInput) -> ExamSession:
        at = self._clock()
        timed_out = False
        with self._uow_factory() as uow:
            command = uow.commands.get(data.command_id.strip())
            if not data.actor or data.actor.strip() != command.target_id.strip():
                raise PolicyValidationError(
                    f"command target {command.target_id} does not match actor {data.actor}"
                )
            if command.status == CommandStatus.PENDING and data.auto_deliver:
                command.deliver(at)
            if command.status != CommandStatus.DELIVERED:
                raise InvalidStateTransitionError(
                    "command is not awaiting acknowledgement"
                )
            session = uow.sessions.get(command.session_id)
            if data.gateway_id is not None:
                gateway_recipient = session.gateway_id == command.target_id
                if gateway_recipient != (data.gateway_id == data.actor):
                    raise PolicyValidationError("command acknowledgement has the wrong sender role")
                if gateway_recipient and command.type not in {
                    CommandType.APPLY_POLICY, CommandType.RESTORE_BASELINE,
                }:
                    raise PolicyValidationError("Gateway cannot acknowledge this command type")
            if command.type == CommandType.APPLY_POLICY and _policy_is_superseded(session, command):
                raise InvalidStateTransitionError("command policy was superseded")
            if command.is_expired(at):
                command.time_out()
                _record_timeout(uow, command, session)
                uow.commit()
                timed_out = True
            else:
                command.acknowledged_at = at
                command.next_retry_at = None

                if not data.success:
                    self._record_failure(session, command, data.error)
                    uow.sessions.save(session)
                    uow.commands.save(command)
                    verification_failure = _policy_verification_failure(data.error)
                    uow.audits.append(
                        session.id,
                        actor=data.actor,
                        action=(
                            "POLICY_VERIFICATION_FAILED"
                            if verification_failure
                            else "COMMAND_FAILED"
                        ),
                        target=command.target_id,
                        details={
                            "command_id": command.id,
                            "type": command.type,
                            "error": command.error,
                            "decision": "DENY" if verification_failure else "FAILED",
                            "reason_code": verification_failure,
                        },
                    )
                    uow.commit()
                    return session

                command.status = CommandStatus.ACKNOWLEDGED
                command.error = None
                self._record_success(session, command, data.policy_hash)
                uow.sessions.save(session)
                uow.commands.save(command)
                uow.audits.append(
                    session.id,
                    actor=data.actor,
                    action="COMMAND_ACKNOWLEDGED",
                    target=command.target_id,
                    details={"command_id": command.id, "type": command.type},
                )
                uow.commit()
                return session

        if timed_out:
            raise InvalidStateTransitionError("command acknowledgement timed out")
        raise InvalidStateTransitionError("unreachable command acknowledgement state")

    @staticmethod
    def _record_failure(
        session: ExamSession, command: Command, error: str | None
    ) -> None:
        command.status = CommandStatus.FAILED
        command.error = error or "target reported command failure"
        if command.type != CommandType.APPLY_POLICY:
            return
        if session.gateway_id is None:
            session.record_management_policy_failure(command.target_id)
        else:
            session.record_policy_failure(command.target_id)

    @staticmethod
    def _record_success(
        session: ExamSession, command: Command, policy_hash: str | None
    ) -> None:
        if command.type == CommandType.APPLY_POLICY:
            if not policy_hash:
                raise PolicyValidationError(
                    "APPLY_POLICY acknowledgement requires policy_hash"
                )
            if session.gateway_id is None:
                session.acknowledge_management_policy(command.target_id, policy_hash)
            else:
                session.acknowledge_policy(command.target_id, policy_hash)
        elif command.type == CommandType.RESTORE_BASELINE:
            if session.gateway_id is None:
                session.acknowledge_management_restore(command.target_id)
            else:
                session.acknowledge_restore(command.target_id)


def _record_timeout(
    uow: UnitOfWork,
    command: Command,
    session: ExamSession | None = None,
) -> None:
    current_session = session or uow.sessions.get(command.session_id)
    if command.type == CommandType.APPLY_POLICY and not _policy_is_superseded(
        current_session, command
    ):
        if current_session.gateway_id is None:
            if current_session.state == SessionState.CREATED:
                current_session.record_management_policy_failure(command.target_id)
                uow.sessions.save(current_session)
        elif current_session.state in {SessionState.DEPLOYING, SessionState.DEGRADED}:
            current_session.record_policy_failure(command.target_id)
            uow.sessions.save(current_session)
    if not uow.commands.save_if_active(command):
        return
    uow.audits.append(
        current_session.id,
        actor="control-server",
        action="COMMAND_TIMED_OUT",
        target=command.target_id,
        details={
            "command_id": command.id,
            "type": command.type,
            "attempt_count": command.attempt_count,
        },
    )


def _policy_is_superseded(session: ExamSession, command: Command) -> bool:
    return (
        session.policy is not None
        and command.payload.get("policy_hash") != session.policy.policy_hash
    )


def _policy_verification_failure(error: str | None) -> str | None:
    normalized = (error or "").lower()
    if "signature" in normalized:
        return "INVALID_POLICY_SIGNATURE"
    if "policy has expired" in normalized or "policy expired" in normalized:
        return "POLICY_EXPIRED"
    return None


def _profile_details(profile: PolicyProfileDefinition) -> PolicyProfileDetails:
    return PolicyProfileDetails(
        id=profile.id,
        label=profile.label,
        description=profile.description,
        rules=profile.rules,
        is_builtin=profile.is_builtin,
    )
