from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import time
from collections.abc import Mapping
from typing import Any
from uuid import uuid4

import httpx

from .config import Settings


class TuyaError(Exception):
    """Sanitized error. Never includes Tuya response bodies or request headers."""


class TuyaTimeout(TuyaError):
    pass


def signed_headers(
    *, method: str, path: str, body: bytes, client_id: str, secret: str,
    timestamp: str, nonce: str, access_token: str = "",
    signature_headers: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Tuya Cloud Authorization HMAC-SHA256 algorithm, verified against its vector.

    Source: https://developer.tuya.com/en/docs/iot/new-singnature?id=Kbw0q34cs2e5g
    Hash the EXACT bytes transmitted. With no custom signed headers the blank
    line between the body hash and URL is required. Paths include the query.
    """
    custom = dict(signature_headers or {})
    canonical_headers = "".join(f"{key}:{value}\n" for key, value in custom.items())
    body_hash = hashlib.sha256(body).hexdigest()
    string_to_sign = f"{method.upper()}\n{body_hash}\n{canonical_headers}\n{path}"
    message = client_id + access_token + timestamp + nonce + string_to_sign
    signature = hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest().upper()
    headers = {
        "client_id": client_id, "t": timestamp, "nonce": nonce,
        "sign_method": "HMAC-SHA256", "sign": signature,
        "Content-Type": "application/json",
    }
    if access_token:
        headers["access_token"] = access_token
    if custom:
        headers.update(custom)
        headers["Signature-Headers"] = ":".join(custom)
    return headers


class TuyaClient:
    def __init__(self, settings: Settings, http: httpx.AsyncClient | None = None):
        self.settings = settings
        self.http = http or httpx.AsyncClient(
            base_url=settings.tuya_base_url,
            timeout=httpx.Timeout(6.0, connect=3.0),
            follow_redirects=False,
            trust_env=False,
        )
        self._token = ""
        self._token_expires = 0.0
        self._token_lock = asyncio.Lock()
        self._online_until = 0.0
        self._online: bool | None = None

    async def close(self) -> None:
        await self.http.aclose()

    async def _signed_request(
        self, method: str, path: str, payload: dict | None = None, *, token: str = ""
    ) -> Any:
        body = b"" if payload is None else json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
        headers = signed_headers(
            method=method, path=path, body=body,
            client_id=self.settings.tuya_client_id,
            secret=self.settings.tuya_client_secret,
            timestamp=str(int(time.time() * 1000)), nonce=uuid4().hex,
            access_token=token,
        )
        try:
            response = await self.http.request(method, path, content=body, headers=headers)
            response.raise_for_status()
        except httpx.TimeoutException:
            raise TuyaTimeout("Tuya request timed out.") from None
        except httpx.HTTPError:
            raise TuyaError("Tuya could not complete the request.") from None
        try:
            data = response.json()
        except (ValueError, UnicodeDecodeError):
            raise TuyaError("Tuya returned an unreadable response.") from None
        if not isinstance(data, dict) or data.get("success") is not True:
            # A bad token is invalidated for a FUTURE request. Never replay this
            # request, especially a control POST, even after refreshing auth.
            if isinstance(data, dict) and str(data.get("code")) in {"1010", "1011"}:
                self._token = ""
                self._token_expires = 0
            raise TuyaError("Tuya rejected the request; check cloud permissions and service entitlement.")
        return data.get("result")

    async def access_token(self) -> str:
        if self._token and time.monotonic() < self._token_expires:
            return self._token
        async with self._token_lock:
            if self._token and time.monotonic() < self._token_expires:
                return self._token
            result = await self._signed_request("GET", "/v1.0/token?grant_type=1")
            if not isinstance(result, dict):
                raise TuyaError("Tuya returned an invalid token response.")
            token = result.get("access_token")
            lifetime = result.get("expire_time")
            if not isinstance(token, str) or not token or type(lifetime) not in {int, float} or lifetime <= 0:
                raise TuyaError("Tuya returned an invalid token response.")
            self._token = token
            # Renew using the same client credentials shortly before expiry.
            # No refresh token is stored or exposed.
            self._token_expires = time.monotonic() + max(0, float(lifetime) - min(60, float(lifetime) / 10))
            return token

    async def request(self, method: str, path: str, payload: dict | None = None) -> Any:
        token = await self.access_token()
        return await self._signed_request(method, path, payload, token=token)

    async def _read_online(self, fresh: bool) -> bool | None:
        started = time.monotonic()
        if not fresh and started < self._online_until:
            return self._online
        details = await self.request("GET", f"/v2.0/cloud/thing/{self.settings.tuya_device_id}")
        online = details.get("is_online") if isinstance(details, dict) else None
        if type(online) is not bool:
            online = None
        # A slower, older response must not supersede a newer check.
        if started + 10 >= self._online_until:
            self._online, self._online_until = online, started + 10
        return online

    async def snapshot(self, *, fresh_online: bool = False) -> tuple[bool | None, list[dict[str, Any]]]:
        online, state = await asyncio.gather(
            self._read_online(fresh_online),
            self.request("GET", f"/v2.0/cloud/thing/{self.settings.tuya_device_id}/shadow/properties"),
        )
        properties = state.get("properties") if isinstance(state, dict) else None
        if not isinstance(properties, list):
            raise TuyaError("Tuya returned an invalid property response.")
        return online, properties

    async def send(self, commands: list[dict]) -> None:
        result = await self.request(
            "POST", f"/v1.0/iot-03/devices/{self.settings.tuya_device_id}/commands",
            {"commands": commands},
        )
        if result is not True:
            raise TuyaError("Tuya did not confirm acceptance of the command.")
