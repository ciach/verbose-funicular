from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator


class CommandRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["open", "stop", "close", "set_position"]
    expected_mode: Literal["mock", "tuya"]
    position: StrictInt | None = Field(default=None, ge=0, le=100)
    request_id: UUID

    @model_validator(mode="after")
    def position_matches_action(self) -> CommandRequest:
        if self.action == "set_position" and self.position is None:
            raise ValueError("set_position requires position from 0 to 100.")
        if self.action != "set_position" and self.position is not None:
            raise ValueError("position is only allowed with set_position.")
        return self

    def tuya_commands(self) -> list[dict[str, str | int]]:
        if self.action == "set_position":
            assert self.position is not None
            return [{"code": "percent_control", "value": self.position}]
        return [{"code": "control", "value": self.action}]


class GarageStatus(BaseModel):
    mode: Literal["mock", "tuya"]
    live_commands_enabled: bool
    online: bool | None
    position_percent: int | None
    position_label: Literal["reported", "unknown"]
    work_state: Literal["opening", "closing"] | None
    motor_fault: bool | None
    # Device update time for percent_state, never the HTTP response time.
    observed_at: datetime | None
    queried_at: datetime
    status_fresh: bool


class CommandResult(BaseModel):
    request_id: UUID
    mode: Literal["mock", "tuya"]
    accepted: bool
    duplicate: bool = False
    message: str
