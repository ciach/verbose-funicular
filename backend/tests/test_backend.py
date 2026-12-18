"""All tests use fake devices and httpx MockTransport. No real network calls."""

from __future__ import annotations

import asyncio
import json
import tempfile
import time
import unittest
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient
from pydantic import ValidationError

from garage_api.app import create_app
from garage_api.config import Settings
from garage_api.journal import RequestJournal
from garage_api.models import CommandRequest
from garage_api.service import GarageService, MockProvider, build_status
from garage_api.tuya import TuyaClient, TuyaError, TuyaTimeout, signed_headers


TEST_TOKEN = "test-only-app-token-" + "a" * 40


def settings(**kwargs) -> Settings:
    values = dict(
        app_token=TEST_TOKEN, mode="tuya", live_commands_enabled=True,
        tuya_client_id="test-client-id", tuya_client_secret="test-secret-not-real",
        tuya_device_id="test-device", journal_path=":memory:",
        movement_cooldown_seconds=0,
    )
    values.update(kwargs)
    return Settings(**values)


def command(action="open", position=None, request_id=None, expected_mode="tuya"):
    return CommandRequest(action=action, position=position, request_id=request_id or uuid4(), expected_mode=expected_mode)


class FakeProvider:
    def __init__(self, online=True):
        self.online = online
        self.sent = []
        self.send_error = None
        self.properties = [
            {"code": "percent_state", "value": 35, "time": int(time.time() * 1000)},
            {"code": "fault", "value": 0, "time": int(time.time() * 1000)},
        ]

    async def snapshot(self, *, fresh_online=False):
        return self.online, self.properties

    async def send(self, commands):
        self.sent.append(commands)
        if self.send_error:
            raise self.send_error

    async def close(self):
        pass


class SigningTests(unittest.TestCase):
    def test_official_cloud_authorization_token_vector(self):
        # Public test vector from Tuya's signing documentation, not credentials.
        result = signed_headers(
            method="GET", path="/v1.0/token?grant_type=1", body=b"",
            client_id="1KAD46OrT9HafiKdsXeg", secret="4OHBOnWOqaEC1mWXOpVL3yV50s0qGSRC",
            timestamp="1588925778000", nonce="5138cc3a9033d69856923fd07b491173",
            signature_headers={"area_id": "29a33e8796834b1efa6", "call_id": "8afdb70ab2ed11eb85290242ac130003"},
        )
        self.assertEqual(result["sign"], "9E48A3E93B302EEECC803C7241985D0A34EB944F40FB573C7B5C2A82158AF13E")
        self.assertEqual(result["Signature-Headers"], "area_id:call_id")

    def test_official_business_api_vector(self):
        result = signed_headers(
            method="GET", path="/v2.0/apps/schema/users?page_no=1&page_size=50", body=b"",
            client_id="1KAD46OrT9HafiKdsXeg", secret="4OHBOnWOqaEC1mWXOpVL3yV50s0qGSRC",
            timestamp="1588925778000", nonce="5138cc3a9033d69856923fd07b491173",
            access_token="3f4eda2bdec17232f67c0b188af3eec1",
            signature_headers={"area_id": "29a33e8796834b1efa6", "call_id": "8afdb70ab2ed11eb85290242ac130003"},
        )
        self.assertEqual(result["sign"], "AE4481C692AA80B25F3A7E12C3A5FD9BBF6251539DD78E565A1A72A508A88784")


class SchemaTests(unittest.TestCase):
    def test_exact_command_codes(self):
        for action in ("open", "stop", "close"):
            self.assertEqual(command(action).tuya_commands(), [{"code": "control", "value": action}])
        for percent in (0, 35, 100):
            self.assertEqual(command("set_position", percent).tuya_commands(), [{"code": "percent_control", "value": percent}])

    def test_reject_unsupported_or_coerced_inputs(self):
        invalid = [
            {"action": "continue"}, {"action": "set_position"},
            {"action": "open", "position": 20},
            {"action": "set_position", "position": True},
            {"action": "set_position", "position": "20"},
            {"action": "set_position", "position": -1},
            {"action": "set_position", "position": 101},
            {"action": "open", "device_id": "another-device"},
        ]
        for values in invalid:
            with self.subTest(values=values), self.assertRaises(ValidationError):
                CommandRequest(request_id=uuid4(), expected_mode="tuya", **values)

    def test_expected_mode_is_required(self):
        with self.assertRaises(ValidationError):
            CommandRequest(action="open", request_id=uuid4())


class TelemetryTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(UTC)
        self.stamp = int(self.now.timestamp() * 1000)

    def test_target_never_becomes_observed_position(self):
        result = build_status(settings(), True, [{"code": "percent_control", "value": 100, "time": self.stamp}], now=self.now)
        self.assertIsNone(result.position_percent)
        self.assertIsNone(result.observed_at)
        self.assertFalse(result.status_fresh)

    def test_stale_position_keeps_timestamp_but_not_freshness(self):
        old = self.stamp - 90_000
        result = build_status(settings(), True, [
            {"code": "percent_state", "value": 35, "time": old},
            {"code": "work_state", "value": "opening", "time": old},
        ], now=self.now)
        self.assertEqual(result.position_percent, 35)
        self.assertEqual(result.position_label, "reported")
        self.assertEqual(result.observed_at, datetime.fromtimestamp(old / 1000, UTC))
        self.assertFalse(result.status_fresh)
        self.assertIsNone(result.work_state)

    def test_absent_or_future_timestamp_never_fresh(self):
        for stamp in (None, self.stamp + 60_000):
            result = build_status(settings(), True, [
                {"code": "percent_state", "value": 35, "time": stamp},
                {"code": "work_state", "value": "opening", "time": stamp},
            ], now=self.now)
            self.assertFalse(result.status_fresh)
            self.assertIsNone(result.work_state)

    def test_stop_supersedes_recent_direction(self):
        result = build_status(settings(), True, [
            {"code": "work_state", "value": "opening", "time": self.stamp - 2000},
            {"code": "control", "value": "stop", "time": self.stamp - 1000},
        ], now=self.now)
        self.assertIsNone(result.work_state)

    def test_offline_is_not_fresh_or_moving_and_bitmap_bit_zero(self):
        result = build_status(settings(), False, [
            {"code": "percent_state", "value": 35, "time": self.stamp},
            {"code": "work_state", "value": "opening", "time": self.stamp},
            {"code": "fault", "value": 3, "time": self.stamp},
        ], now=self.now)
        self.assertFalse(result.status_fresh)
        self.assertIsNone(result.work_state)
        self.assertTrue(result.motor_fault)


class RouteTests(unittest.TestCase):
    def test_auth_health_and_mock_contract(self):
        with TestClient(create_app(settings(mode="mock"))) as client:
            health = client.get("/healthz")
            self.assertEqual(health.json(), {"status": "ok", "mode": "mock"})
            self.assertNotIn(TEST_TOKEN, health.text)
            self.assertEqual(client.get("/api/v1/garage").status_code, 401)
            self.assertEqual(client.get("/api/v1/garage", headers={"Authorization": "Bearer wrong"}).status_code, 401)
            headers = {"Authorization": "Bearer " + TEST_TOKEN}
            status = client.get("/api/v1/garage", headers=headers)
            self.assertEqual(status.status_code, 200)
            self.assertEqual(status.json()["mode"], "mock")
            self.assertFalse(status.json()["live_commands_enabled"])
            self.assertIn("queried_at", status.json())
            self.assertEqual(status.headers["cache-control"], "no-store")
            self.assertRegex(status.headers["server-timing"], r"^garage;dur=\d+\.\d$")
            sent = client.post("/api/v1/garage/commands", headers=headers, json={"action": "open", "expected_mode": "mock", "request_id": str(uuid4())})
            self.assertEqual(sent.status_code, 200)
            self.assertTrue(sent.json()["accepted"])
            self.assertEqual(sent.json()["mode"], "mock")
            self.assertIn("no real door", sent.json()["message"])
            self.assertNotIn("position_percent", sent.json())
            self.assertLess(client.get("/api/v1/garage", headers=headers).json()["position_percent"], 100)

    def test_live_is_disabled_until_configured_and_errors_do_not_echo_input(self):
        fake = FakeProvider()
        with TestClient(create_app(settings(live_commands_enabled=False), fake)) as client:
            headers = {"Authorization": "Bearer " + TEST_TOKEN}
            sent = client.post("/api/v1/garage/commands", headers=headers, json={"action": "open", "expected_mode": "tuya", "request_id": str(uuid4())})
            self.assertEqual(sent.status_code, 403)
            self.assertFalse(sent.json()["accepted"])
            self.assertEqual(fake.sent, [])
            invalid = client.post("/api/v1/garage/commands", headers=headers, json={"action": "secret-should-not-be-echoed"})
            self.assertEqual(invalid.status_code, 422)
            self.assertNotIn("secret-should-not-be-echoed", invalid.text)

    def test_weak_token_rejected(self):
        with self.assertRaises(ValueError):
            settings(app_token="demo")


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.config = settings()
        self.provider = FakeProvider()
        self.journal = RequestJournal(":memory:", 604800, 100)
        self.service = GarageService(self.config, self.provider, self.journal)

    async def asyncTearDown(self):
        self.journal.close()

    async def test_duplicate_is_not_resent_and_reuse_with_different_action_fails(self):
        request = command()
        code, first = await self.service.command(request)
        _, duplicate = await self.service.command(request)
        conflict, _ = await self.service.command(command("close", request_id=request.request_id))
        self.assertEqual(code, 200)
        self.assertTrue(first.accepted)
        self.assertTrue(duplicate.duplicate)
        self.assertEqual(conflict, 409)
        self.assertEqual(len(self.provider.sent), 1)

    async def test_offline_or_unknown_connectivity_blocks_movement(self):
        for online in (False, None):
            self.provider.online = online
            code, result = await self.service.command(command())
            self.assertEqual(code, 409)
            self.assertFalse(result.accepted)
        self.assertEqual(self.provider.sent, [])

    async def test_cached_mock_request_cannot_move_real_motor_after_mode_change(self):
        self.assertEqual(self.config.mode, "tuya")
        self.assertTrue(self.config.live_enabled)
        request = command(expected_mode="mock")
        code, result = await self.service.command(request)
        self.assertEqual(code, 409)
        self.assertFalse(result.accepted)
        self.assertIn("refresh status", result.message)
        self.assertEqual(self.provider.sent, [])
        # Merely changing the mode on the same UUID cannot turn a failed demo
        # action into a live action: the mode is bound into the journal entry.
        code, result = await self.service.command(command(request_id=request.request_id, expected_mode="tuya"))
        self.assertEqual(code, 409)
        self.assertTrue(result.duplicate)
        self.assertEqual(self.provider.sent, [])

    async def test_reported_motor_fault_blocks_movement(self):
        self.provider.properties.append({"code": "fault", "value": 1})
        code, result = await self.service.command(command())
        self.assertEqual(code, 409)
        self.assertFalse(result.accepted)
        self.assertEqual(self.provider.sent, [])

    async def test_post_timeout_is_recorded_and_never_retried(self):
        self.provider.send_error = TuyaTimeout("private provider detail")
        request = command()
        code, first = await self.service.command(request)
        _, second = await self.service.command(request)
        self.assertEqual(code, 504)
        self.assertFalse(first.accepted)
        self.assertIn("unknown", first.message)
        self.assertNotIn("private", first.message)
        self.assertTrue(second.duplicate)
        self.assertEqual(len(self.provider.sent), 1)

    async def test_post_failure_is_recorded_and_never_retried(self):
        self.provider.send_error = TuyaError("secret upstream error")
        request = command()
        code, first = await self.service.command(request)
        await self.service.command(request)
        self.assertEqual(code, 502)
        self.assertFalse(first.accepted)
        self.assertNotIn("secret", first.message)
        self.assertEqual(len(self.provider.sent), 1)

    async def test_ack_does_not_change_reported_state(self):
        before = await self.service.status()
        _, accepted = await self.service.command(command())
        after = await self.service.status()
        self.assertTrue(accepted.accepted)
        self.assertIn("not confirmed", accepted.message)
        self.assertEqual(before.position_percent, after.position_percent)
        self.assertEqual(before.observed_at, after.observed_at)

    async def test_stop_bypasses_cooldown_and_unknown_status(self):
        self.service.settings = replace(self.config, movement_cooldown_seconds=60)
        await self.service.command(command())
        rejected, _ = await self.service.command(command("close"))
        self.provider.online = None
        stopped, result = await self.service.command(command("stop"))
        self.assertEqual(rejected, 429)
        self.assertEqual(stopped, 200)
        self.assertTrue(result.accepted)
        self.assertEqual(self.provider.sent[-1], [{"code": "control", "value": "stop"}])

    async def test_stop_fences_earlier_movement_preflight(self):
        started, resume = asyncio.Event(), asyncio.Event()

        async def delayed_snapshot(*, fresh_online=False):
            started.set()
            await resume.wait()
            return True, self.provider.properties

        self.provider.snapshot = delayed_snapshot
        opening = asyncio.create_task(self.service.command(command()))
        await started.wait()
        stop_code, _ = await self.service.command(command("stop"))
        resume.set()
        open_code, result = await opening
        self.assertEqual(stop_code, 200)
        self.assertEqual(open_code, 409)
        self.assertFalse(result.accepted)
        self.assertEqual(self.provider.sent, [[{"code": "control", "value": "stop"}]])

    async def test_stop_orders_after_already_dispatched_movement(self):
        entered, release = asyncio.Event(), asyncio.Event()

        async def slow_send(commands):
            self.provider.sent.append(commands)
            if commands[0]["value"] == "open":
                entered.set()
                await release.wait()

        self.provider.send = slow_send
        opening = asyncio.create_task(self.service.command(command()))
        await entered.wait()
        stopping = asyncio.create_task(self.service.command(command("stop")))
        await asyncio.sleep(0)
        release.set()
        self.assertEqual((await opening)[0], 200)
        self.assertEqual((await stopping)[0], 200)
        self.assertEqual([item[0]["value"] for item in self.provider.sent], ["open", "stop"])

    async def test_total_deadline_after_send_is_durable(self):
        async def stalled_send(commands):
            self.provider.sent.append(commands)
            await asyncio.Event().wait()

        self.provider.send = stalled_send
        request = command()
        with patch("garage_api.service.REQUEST_DEADLINE_SECONDS", 0.02):
            code, result = await self.service.command(request)
        self.assertEqual(code, 504)
        self.assertFalse(result.accepted)
        self.assertIn("unknown", result.message)
        _, duplicate = await self.service.command(request)
        self.assertTrue(duplicate.duplicate)
        self.assertEqual(len(self.provider.sent), 1)

    async def test_pending_and_completed_receipts_survive_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "journal.sqlite3")
            journal = RequestJournal(path, 604800, 100)
            service = GarageService(self.config, self.provider, journal)
            completed, pending = command(), command()
            await service.command(completed)
            journal.claim(pending)  # Models a crash after reservation.
            journal.close()
            journal = RequestJournal(path, 604800, 100)
            try:
                service = GarageService(self.config, self.provider, journal)
                _, duplicate = await service.command(completed)
                pending_code, uncertain = await service.command(pending)
                self.assertTrue(duplicate.duplicate)
                self.assertEqual(pending_code, 202)
                self.assertFalse(uncertain.accepted)
                self.assertTrue(uncertain.duplicate)
                self.assertEqual(len(self.provider.sent), 1)
            finally:
                journal.close()

    async def test_full_journal_fails_closed_without_evicting_old_receipts(self):
        self.journal.max_entries = 1
        request = command()
        await self.service.command(request)
        code, _ = await self.service.command(command("close"))
        _, duplicate = await self.service.command(request)
        self.assertEqual(code, 503)
        self.assertTrue(duplicate.duplicate)
        self.assertEqual(len(self.provider.sent), 1)


    async def test_poll_reuses_online_only_and_movement_rechecks_device(self):
        calls = []
        online = True

        async def request(method, path):
            self.assertEqual(method, "GET")
            calls.append(path)
            if path.endswith("/shadow/properties"):
                return {"properties": self.provider.properties}
            return {"is_online": online}

        client = TuyaClient(self.config)
        self.addAsyncCleanup(client.close)
        client.request = request
        service = GarageService(self.config, client, self.journal)
        self.assertEqual((await service.status()).position_percent, 35)
        self.provider.properties[0]["value"] = 59
        self.assertEqual((await service.status()).position_percent, 59)
        self.assertEqual(len(calls), 3)
        online = False
        code, result = await service.command(command())
        self.assertEqual(code, 409)
        self.assertFalse(result.accepted)
        self.assertEqual(len(calls), 5)
        client._online_until = 0
        online = True
        self.assertTrue((await service.status()).online)
        self.assertEqual(len(calls), 7)


class TuyaTransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_token_cache_and_exact_json_body(self):
        seen = []

        def handler(request):
            seen.append(request)
            if request.url.path == "/v1.0/token":
                return httpx.Response(200, json={"success": True, "result": {"access_token": "test-token", "expire_time": 7200}})
            self.assertEqual(request.headers["access_token"], "test-token")
            self.assertEqual(request.content, b'{"commands":[{"code":"control","value":"stop"}]}')
            return httpx.Response(200, json={"success": True, "result": True})

        client = TuyaClient(settings(), httpx.AsyncClient(base_url="https://openapi.tuyaeu.com", transport=httpx.MockTransport(handler)))
        try:
            await client.send([{"code": "control", "value": "stop"}])
            await client.send([{"code": "control", "value": "stop"}])
            self.assertEqual(sum(r.url.path == "/v1.0/token" for r in seen), 1)
            client._token_expires = 0
            await client.send([{"code": "control", "value": "stop"}])
            self.assertEqual(sum(r.url.path == "/v1.0/token" for r in seen), 2)
        finally:
            await client.close()

    async def test_invalid_token_does_not_retry_post_or_leak_response(self):
        posts = []

        def handler(request):
            if request.url.path == "/v1.0/token":
                return httpx.Response(200, json={"success": True, "result": {"access_token": "test-token", "expire_time": 7200}})
            posts.append(request)
            return httpx.Response(200, json={"success": False, "code": 1010, "msg": "sensitive-device-secret"})

        client = TuyaClient(settings(), httpx.AsyncClient(base_url="https://openapi.tuyaeu.com", transport=httpx.MockTransport(handler)))
        try:
            with self.assertRaises(TuyaError) as raised:
                await client.send([{"code": "control", "value": "open"}])
            self.assertNotIn("sensitive", str(raised.exception))
            self.assertEqual(len(posts), 1)
            self.assertEqual(client._token, "")
        finally:
            await client.close()


if __name__ == "__main__":
    unittest.main()
