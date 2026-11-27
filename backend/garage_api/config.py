from __future__ import annotations

import os
import re
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Settings:
    app_token: str = field(repr=False)
    mode: str = "mock"
    live_commands_enabled: bool = False
    tuya_client_id: str = field(default="", repr=False)
    tuya_client_secret: str = field(default="", repr=False)
    tuya_device_id: str = field(default="", repr=False)
    tuya_base_url: str = "https://openapi.tuyaeu.com"
    journal_path: str = "./data/requests.sqlite3"
    journal_ttl_seconds: int = 7 * 24 * 60 * 60
    journal_max_entries: int = 10_000
    status_max_age_seconds: float = 30.0
    work_state_max_age_seconds: float = 10.0
    movement_cooldown_seconds: float = 2.0

    def __post_init__(self) -> None:
        if len(self.app_token) < 32 or not self.app_token.isascii():
            raise ValueError("GARAGE_APP_TOKEN must contain at least 32 ASCII characters; generate a random token.")
        if self.mode not in {"mock", "tuya"}:
            raise ValueError("GARAGE_MODE must be mock or tuya.")
        if self.mode == "tuya":
            if not self.tuya_client_id or not self.tuya_client_secret:
                raise ValueError("Tuya mode requires TUYA_CLIENT_ID and TUYA_CLIENT_SECRET.")
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", self.tuya_device_id):
                raise ValueError("Tuya mode requires a valid TUYA_DEVICE_ID.")
        if self.tuya_base_url != "https://openapi.tuyaeu.com":
            raise ValueError("This prototype is configured for Tuya Central Europe only.")
        if self.journal_max_entries < 1 or self.journal_ttl_seconds < 60:
            raise ValueError("Invalid idempotency journal limits.")

    @classmethod
    def from_env(cls) -> Settings:
        flag = os.getenv("GARAGE_LIVE_COMMANDS_ENABLED", "false").lower()
        if flag not in {"true", "false"}:
            raise ValueError("GARAGE_LIVE_COMMANDS_ENABLED must be true or false.")
        return cls(
            app_token=os.getenv("GARAGE_APP_TOKEN", ""),
            mode=os.getenv("GARAGE_MODE", "mock"),
            live_commands_enabled=flag == "true",
            tuya_client_id=os.getenv("TUYA_CLIENT_ID", ""),
            tuya_client_secret=os.getenv("TUYA_CLIENT_SECRET", ""),
            tuya_device_id=os.getenv("TUYA_DEVICE_ID", ""),
            tuya_base_url=os.getenv("TUYA_BASE_URL", "https://openapi.tuyaeu.com").rstrip("/"),
            journal_path=os.getenv("GARAGE_JOURNAL_PATH", "./data/requests.sqlite3"),
        )

    @property
    def live_enabled(self) -> bool:
        return self.mode == "tuya" and self.live_commands_enabled
