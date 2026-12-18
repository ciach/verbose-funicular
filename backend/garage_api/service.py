from __future__ import annotations

import asyncio
import math
import sqlite3
import time
from datetime import UTC, datetime
from typing import Any, Protocol

from .config import Settings
from .journal import JournalFull, RequestJournal
from .models import CommandRequest, CommandResult, GarageStatus
from .tuya import TuyaError, TuyaTimeout

REQUEST_DEADLINE_SECONDS = 9.0


class Provider(Protocol):
    async def snapshot(self, *, fresh_online: bool = False) -> tuple[bool | None, list[dict[str, Any]]]: ...
    async def send(self, commands: list[dict]) -> None: ...
    async def close(self) -> None: ...


def property_timestamp(value: Any) -> datetime | None:
    # Tuya's property time is milliseconds since the epoch. Do not fall back to
    # its top-level `t` (HTTP response time) or the local query time.
    if type(value) not in {int, float} or not math.isfinite(value) or value <= 0:
        return None
    try:
        return datetime.fromtimestamp(value / 1000, UTC)
    except (OverflowError, OSError, ValueError):
        return None


def build_status(
    settings: Settings, online: bool | None, properties: list[dict],
    *, now: datetime | None = None,
) -> GarageStatus:
    now = now or datetime.now(UTC)
    by_code: dict[str, dict] = {}
    for item in properties:
        if isinstance(item, dict) and isinstance(item.get("code"), str):
            by_code[item["code"]] = item

    # percent_control is the commanded target and is NEVER proof of position.
    position_property = by_code.get("percent_state", {})
    position = position_property.get("value")
    if type(position) is not int or not 0 <= position <= 100:
        position = None
    observed_at = property_timestamp(position_property.get("time")) if position is not None else None

    def fresh(timestamp: datetime | None, max_age: float) -> bool:
        return bool(timestamp and 0 <= (now - timestamp).total_seconds() <= max_age)

    work_property = by_code.get("work_state", {})
    work = work_property.get("value")
    work_time = property_timestamp(work_property.get("time"))
    if work not in {"opening", "closing"} or online is not True or not fresh(work_time, settings.work_state_max_age_seconds):
        work = None
    control = by_code.get("control", {})
    control_time = property_timestamp(control.get("time"))
    if control.get("value") == "stop" and control_time and work_time and control_time >= work_time:
        work = None
    # A recent work_state is only a last reported direction, not proof the motor
    # is still moving; this device has no stopped value in that enum.
    fault_raw = by_code.get("fault", {}).get("value")
    fault = bool(fault_raw & 1) if type(fault_raw) is int and fault_raw >= 0 else None

    return GarageStatus(
        mode=settings.mode, live_commands_enabled=settings.live_enabled,
        online=online, position_percent=position,
        position_label="reported" if position is not None else "unknown",
        work_state=work, motor_fault=fault,
        observed_at=observed_at, queried_at=now,
        status_fresh=online is True and fresh(observed_at, settings.status_max_age_seconds),
    )


class MockProvider:
    """Local, explicitly simulated motion. No sockets or Tuya credentials used."""

    def __init__(self):
        self.position = 35.0
        self.target = self.position
        self.last_tick = time.monotonic()
        self.control = "stop"
        self.control_time = int(time.time() * 1000)

    def _tick(self) -> None:
        now = time.monotonic()
        step = max(0, now - self.last_tick) * 12
        if self.position < self.target:
            self.position = min(self.target, self.position + step)
        elif self.position > self.target:
            self.position = max(self.target, self.position - step)
        self.last_tick = now

    async def snapshot(self, *, fresh_online: bool = False) -> tuple[bool, list[dict]]:
        self._tick()
        stamp = int(time.time() * 1000)
        properties = [
            {"code": "percent_state", "value": round(self.position), "time": stamp},
            {"code": "percent_control", "value": round(self.target), "time": self.control_time},
            {"code": "fault", "value": 0, "time": stamp},
            {"code": "control", "value": self.control, "time": self.control_time},
        ]
        if self.position != self.target:
            properties.append({
                "code": "work_state", "value": "opening" if self.target > self.position else "closing", "time": stamp,
            })
        return True, properties

    async def send(self, commands: list[dict]) -> None:
        self._tick()
        command = commands[0]
        if command["code"] == "percent_control":
            self.target = float(command["value"])
            self.control = "open" if self.target > self.position else "close"
        else:
            self.control = str(command["value"])
            self.target = {"open": 100.0, "close": 0.0, "stop": self.position}[self.control]
        self.control_time = int(time.time() * 1000)

    async def close(self) -> None:
        pass


class GarageService:
    def __init__(self, settings: Settings, provider: Provider, journal: RequestJournal):
        self.settings, self.provider, self.journal = settings, provider, journal
        self._movement_lock = asyncio.Lock()
        self._send_lock = asyncio.Lock()
        self._stop_generation = 0
        self._stop_waiters = 0
        self._last_movement = -math.inf

    async def status(self, *, fresh_online: bool = False) -> GarageStatus:
        async with asyncio.timeout(REQUEST_DEADLINE_SECONDS):
            online, properties = await self.provider.snapshot(fresh_online=fresh_online)
        return build_status(self.settings, online, properties)

    def _result(self, request: CommandRequest, accepted: bool, message: str, *, duplicate: bool = False) -> CommandResult:
        return CommandResult(
            request_id=request.request_id, mode=self.settings.mode,
            accepted=accepted, duplicate=duplicate, message=message,
        )

    async def command(self, request: CommandRequest) -> tuple[int, CommandResult]:
        try:
            prior = self.journal.claim(request)
        except (JournalFull, sqlite3.Error):
            return 503, self._result(request, False, "Request journal unavailable or full; command was not sent.")
        if prior:
            if prior.conflict:
                return 409, self._result(request, False, "This request_id was already used for a different command.", duplicate=True)
            if prior.response is not None:
                response = CommandResult.model_validate(prior.response).model_copy(update={"duplicate": True})
                return prior.http_status or 200, response
            return 202, self._result(
                request, False, "Previous request is pending or its outcome is unknown; it will not be resent.", duplicate=True,
            )

        try:
            # Includes preflight, token acquisition, send-lock wait and POST.
            # The phone uses a longer deadline so it normally receives this
            # recorded result instead of timing out independently.
            async with asyncio.timeout(REQUEST_DEADLINE_SECONDS):
                status, result = await self._execute(request)
        except TimeoutError:
            status, result = 504, self._result(request, False, "Request deadline exceeded; outcome is unknown. Check the door before a new command. This request will not be resent.")
        except asyncio.CancelledError:
            self.journal.finish(self._result(request, False, "Outcome unknown after interruption; check the door before a new command."), 503)
            raise
        except Exception:
            # Keep unexpected errors and every upstream secret out of responses.
            status, result = 503, self._result(request, False, "Request outcome unknown; check the door before a new command.")
        try:
            self.journal.finish(result, status)
        except sqlite3.Error:
            # The durable pending reservation still prevents resending this UUID.
            return 503, self._result(request, False, "Request outcome could not be recorded; check the door before a new command.")
        return status, result

    async def _execute(self, request: CommandRequest) -> tuple[int, CommandResult]:
        if request.expected_mode != self.settings.mode:
            return 409, self._result(request, False, "Server mode changed; refresh status and confirm a new command. Nothing was sent.")
        if self.settings.mode == "tuya" and not self.settings.live_enabled:
            return 403, self._result(request, False, "Live commands are disabled on this server.")

        if request.action == "stop":
            # STOP cancels movement still in preflight. It bypasses cooldown and
            # the preflight lock; a send already in progress finishes first so
            # a late OPEN cannot be sent after this STOP by this process.
            self._stop_generation += 1
            self._stop_waiters += 1
            try:
                async with self._send_lock:
                    return await self._dispatch(request)
            finally:
                self._stop_waiters -= 1

        if self._movement_lock.locked() or self._stop_waiters:
            return 409, self._result(request, False, "Another command is in progress; movement was not sent.")
        if time.monotonic() - self._last_movement < self.settings.movement_cooldown_seconds:
            return 429, self._result(request, False, "Movement cooldown; command was not sent. STOP remains available.")

        async with self._movement_lock:
            generation = self._stop_generation
            try:
                snapshot = await self.status(fresh_online=True)
            except (TuyaError, TimeoutError):
                return 502, self._result(request, False, "Status check failed; movement was not sent.")
            if snapshot.online is not True:
                return 409, self._result(request, False, "Device is offline or connectivity is unknown; movement was not sent.")
            if snapshot.motor_fault is True:
                return 409, self._result(request, False, "Motor fault was reported; movement was not sent.")
            async with self._send_lock:
                if generation != self._stop_generation or self._stop_waiters:
                    return 409, self._result(request, False, "Movement was cancelled by a newer STOP request.")
                self._last_movement = time.monotonic()
                return await self._dispatch(request)

    async def _dispatch(self, request: CommandRequest) -> tuple[int, CommandResult]:
        try:
            async with asyncio.timeout(REQUEST_DEADLINE_SECONDS):
                await self.provider.send(request.tuya_commands())
        except (TuyaTimeout, TimeoutError):
            return 504, self._result(request, False, "Command outcome unknown after timeout; check the door before a new command. This request will not be resent.")
        except TuyaError:
            return 502, self._result(request, False, "Tuya did not confirm the command; check the door before a new command. This request will not be resent.")
        if self.settings.mode == "mock":
            return 200, self._result(request, True, "Demo command accepted by the simulator; no real door was controlled.")
        return 200, self._result(request, True, "Tuya accepted the command. Physical door position is not confirmed.")
