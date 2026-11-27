# Validation record

Date: 22 November 2026. Version: 0.1.0.

This record describes verification performed in the development environment. No owner API credentials were supplied to the code, no developer preview was uploaded, and no physical garage command was issued.

## Completed checks

| Check | Result |
| --- | --- |
| Python backend behavioral suite | 28 tests passed |
| Watch/phone JavaScript behavioral suite | 16 tests passed |
| Native Uvicorn startup with environment file | Passed |
| Phone handler to running FastAPI bridge over loopback | Passed in mock mode |
| Official Zeus build | Passed; development ZAB package produced |
| Independent integration review | Material findings fixed; no remaining high-impact implementation blocker identified in the reviewed source |

### Backend tests

The backend suite exercises official Tuya HMAC test vectors, exact request-body hashing, token caching/renewal, bearer authentication, strict actions and percentage types, fixed-device targeting, disabled live mode, offline/fault refusal, command acknowledgement separated from position, missing/stale/future telemetry timestamps, Stop ordering and cancellation of preflight movement, persistent duplicate suppression, conflicting duplicate payloads, timeouts, interrupted outcomes, journal capacity, and required expected-mode protection.

Run from `backend/` with its dependencies installed:

```bash
python -m unittest discover -s tests -v
```

### Watch and phone tests

The JavaScript tests exercise the actual phone bridge handler and controller: HTTPS/token validation, parsing object and JSON-string response bodies, error classification, timeouts without retries, delayed command expiry, pending duplicate outcomes, two-step confirmation and expiry, Stop overlap, acknowledgement semantics, and forwarding the mode displayed during confirmation.

Run from `watch/`:

```bash
npm test
```

### Cross-component mock test

The actual `watch/lib/bridge.js` handler was connected to a real Uvicorn/FastAPI process on loopback. A small adapter reproduced Zepp's response shape using local HTTP, while retaining the handler's normal HTTPS URL validation. This tested status parsing, authenticated Open acknowledgement, repeated UUID suppression, immediate Stop, mode-mismatch refusal, and the fact that command acknowledgement does not immediately set the reported position to its target. No external network request was made by this test.

This test does not validate a phone TLS connection, Bluetooth delivery, or Zepp's embedded JavaScript engine.

### Build artifact

The official `@zeppos/zeus-cli` version 1.10.2 compiled and packaged the Mini App with Node.js 22.23.5. Its build processed the JavaScript, converted image assets, ran the QuickJS compiler, and produced a ZAB containing the watch package, companion package, and manifest.

- Archive: `release/garage-watch-development.zab`
- App ID: `1000001`, a development placeholder
- Device sources: `10813697`, `10813699`
- Target API: `4.2`
- Target watch: Amazfit Active Max, Zepp OS 5.0, 480 x 480

The provided Node.js 24.22.3 runtime triggered an upstream Zeus loader cancellation error. The successful build used Node 22. The unmodified official device catalogue was fetched into Zeus's normal cache in the build environment after the loader's download path failed; no SDK source or device definitions were fabricated or patched.

### Runtime versions

| Component | Verified version |
| --- | --- |
| Python | 3.12.14 |
| FastAPI | 0.141.1 |
| Pydantic | 2.13.4 |
| HTTPX | 0.28.1 |
| Uvicorn | 0.52.1 |
| python-dotenv | 1.2.2 |
| Node, official build | 22.23.5 |
| Zeus CLI | 1.10.2 |
| Zepp ZML | 0.0.43 |

## Still required on the owner's setup

1. Configure private Tuya credentials and confirm this project can read timestamped shadow properties. Previously supplied screenshots and JSON established metadata/specification access only.
2. Run the bridge behind trusted HTTPS reachable by the phone, including on mobile data.
3. Assign the owner's Zepp Mini App ID, rebuild, install using the official preview flow, and verify the settings screen, circular UI, Bluetooth messages, and phone background behavior on the Active Max.
4. Verify real status in read-only mode before explicitly enabling commands.
5. Supervise the first physical Open, Stop, Close, and percentage tests. Check the meaning of reported percentage values on this installation and the behavior of existing motor limits and safety devices.

Docker was not available in the development environment. Its Dockerfile and Compose configuration were reviewed but were not built or executed. Native Python startup was exercised instead.

## Interpretation limits

- Cloud acceptance is not proof of movement or final position.
- `percent_state` is motor-reported telemetry; its physical accuracy is not established by these tests.
- `work_state` lacks a stopped value; it is shown as a last report.
- A timeout after dispatch leaves an unknown outcome. No automatic control retry occurs.
- Stop is a normal cloud request, may wait behind an in-flight request, and is not an emergency-stop mechanism.
- The watch needs a successful status read before it knows which mode to bind commands to. Every command carries that mode, preventing a cached demo screen from dispatching real motion after a server mode change.
- Preserve the SQLite journal and run one backend worker/replica. Duplicate protection is limited to the retained receipts; it does not create exactly-once semantics in Tuya's cloud.
