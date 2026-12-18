# Garage Watch — A-OK AM45 / Amazfit Active Max

A personal Zepp OS Mini App and Python bridge for the A-OK AM45 Plus Block Wi-Fi motor already paired with Tuya Smart. The supplied device specification is built into the command mapping: `control=open|stop|close`, with percentage targeting supported by the bridge.

**Always-on server setup:** Follow [Run Garage Watch on an Ubuntu server](docs/SERVER.md) to deploy the bridge on `backup.local` with Docker and a permanent Cloudflare hostname.

## Upgrade to 0.2.0

Keep your existing `backend/.env`, Docker journal volume, bridge settings and Zepp app ID. The included build uses this checkout's ID `1138076`. From the project root, with Node.js 22 installed, run

```bash
docker compose up -d --build garage-api
cd watch
npm ci
npm run build
npm run preview
```

Scan the preview QR code in Zepp Developer Mode. If your registered ID differs, follow section 3 before building.

The top badge shows the raw reported percentage. Tap it to refresh or resume automatic checks. The line below retains the value from the most recent command tap. The shutter animation is an estimate. A newer report can repeat the same percentage and does not prove that the door moved.

After a command response the watch reads immediately, then waits two seconds after each completed read for up to 45 seconds. Normal checks wait 15 seconds. Automatic checks pause after two minutes without interaction. An unknown command outcome still requires inspecting the door and reopening Garage.

**Checked** measures time since the watch received a successful status response. **Report** measures time since the position timestamp. A recent check can return an old motor reading. Missing or invalid times show as `--`. The bridge reuses the online flag for up to ten seconds during polling. Each read fetches position properties and each movement preflight checks connectivity again.

To measure delays on the Docker host with the backend Python dependencies installed, run

```bash
python3 scripts/check_feedback.py --env-file backend/.env --samples 10 --interval 2
```

This reads local status only. It prints round-trip time, bridge query duration and report age at query time. It excludes Bluetooth and the phone network. Older bridges show an unknown query duration.

## What it does

- Up, Stop and Down each send one command on tap. The watch reads status on launch and every 15 seconds while active and idle.
- A side dot shows live readiness (green), demo (blue), connecting or sending (amber), and a blocked or failed operation (red). Detailed telemetry is available through the bridge API.
- The phone's Zepp app carries network traffic through a Side Service; keep the watch connected to the phone by Bluetooth.
- A Python service holds the Tuya Client Secret, signs requests, manages access tokens, and limits the app to the configured garage device.
- A persistent SQLite journal deduplicates request IDs, including across backend restarts. Control requests are not automatically retried after a timeout.
- Tuya movement is disabled until `GARAGE_LIVE_COMMANDS_ENABLED=true` is set deliberately. Demo actions work without Tuya access. Each command includes its displayed mode, and the server rejects a mode mismatch so a cached Demo screen cannot trigger real movement after a configuration change.

Stop travels through the same phone, internet, bridge, and Tuya path as other commands. It is not a hardwired emergency stop. A network timeout can leave a movement outcome unknown; inspect the door and its reported status before issuing another movement command.

## Components

| Location | Purpose |
| --- | --- |
| `watch/` | Zepp watch UI, phone Side Service, app settings, package lock, and JavaScript checks |
| `backend/` | FastAPI bridge, Tuya client, idempotency journal, Dockerfile, environment template, and Python checks |
| `fixtures/tuya-specification.json` | Sanitized command/status schema provided by the owner |
| `docs/COMMANDS.md` | Exact motor mappings and telemetry interpretation |
| `docs/VALIDATION.md` | Recorded verification and remaining hardware checks |
| `release/garage-watch-development.zab` | Compiled development package for Zepp app ID `1138076` |
| `compose.yaml` | One backend process with a persistent journal volume |

The request path is: watch Mini App, then Bluetooth to Zepp on the phone, then HTTPS to the bridge, then the Tuya cloud, and finally the motor's existing Wi-Fi connection. The watch does not independently connect to the motor or to the internet in this implementation.

## 1. Start the simulated backend

Requirements: Docker with Compose, or Python 3.12+ for the native alternative below.

From the project root, copy the template:

```bash
cp backend/.env.example backend/.env
```

Generate a separate high-entropy **garage app token** locally:

```bash
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Paste that value into `GARAGE_APP_TOKEN` in `backend/.env`. It is the token you will also enter in the Zepp settings. Keep the starting mode as:

```dotenv
GARAGE_MODE=mock
GARAGE_LIVE_COMMANDS_ENABLED=false
```

Start the backend:

```bash
docker compose up --build -d
```

Check basic process health:

```bash
curl --fail http://127.0.0.1:8080/healthz
```

This endpoint checks the bridge process. It does not prove Tuya access or the physical door's state.

### Native Python alternative

From the project root:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install ./backend
```

Then start the service from `backend/`:

```bash
cd backend
../.venv/bin/python -m uvicorn garage_api.app:create_app --factory --env-file .env --host 127.0.0.1 --port 8080
```

Use one worker. The journal persists at the configured path. Keep that path on persistent storage, and do not remove the Docker journal volume during normal upgrades. Deduplication is bounded by the journal's retention period; it is not an exactly-once guarantee from Tuya or the motor.

## 2. Make the bridge reachable from your phone

The watch settings require an HTTPS base URL such as `https://garage.example.com`. Use a trusted TLS certificate and an HTTPS reverse proxy, outbound tunnel, or VPN arrangement that your phone can reach on mobile data.

The default Compose mapping exposes port 8080 only on the server's loopback interface. Put the HTTPS proxy on that host, or adapt a private container network if your proxy runs in another container. A public host binding by itself does not provide HTTPS.

The upstream must accept the app's `Authorization: Bearer ...` header without an interactive web login. Keep this bearer check enabled. Do not put credentials, a query string, or fragments in the base URL. If the home connection uses CGNAT, an outbound tunnel or suitable VPN is needed for remote access; a local `.local` hostname will not provide internet reachability.

### Host the bridge on Render

Place `render.yaml` at the root of a private Git repository alongside the backend source. For a deployment-only repository, include the blueprint, `backend/Dockerfile`, `backend/.dockerignore`, `backend/pyproject.toml`, and `backend/garage_api/*.py`. Keep `backend/.env` on your machine.

In Render choose **New → Blueprint**, select that repository, review the paid Starter instance and disk, and enter the four requested values from your local configuration. The blueprint creates one Docker service in Frankfurt with a 1 GB disk mounted at `/data`. The new instance starts in Tuya read-only mode.

Once healthy, open the service's HTTPS URL with `/healthz`. To verify an actual authenticated motor read, run the following in Bash from the project directory, replacing the example origin with your Render URL. This sends a status request and prints the mode, online state, and live setting.

```bash
bridge_origin=https://YOUR-SERVICE.onrender.com
(
  source backend/.env
  printf 'Authorization: Bearer %s\n' "$GARAGE_APP_TOKEN" |
    curl --fail --silent --show-error --header @- "$bridge_origin/api/v1/garage" |
    python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["mode"], d["online"], d["live_commands_enabled"])'
)
```

Expect `tuya True False` with the motor online. Once pending commands have settled, set the new origin in Zepp, stop the old tunnel and local bridge, then set `GARAGE_LIVE_COMMANDS_ENABLED` to `"true"` in the blueprint and sync it to Render. On mobile data, reopen Garage with the laptop off and check for the green ready dot.

## 3. Build and install the watch Mini App

Use **Node.js 22** and npm. The Zepp CLI is pinned in the project; no global install is needed. The official build passed with Node 22.24.0. This CLI's loader failed under the provided Node 24 runtime, so use the verified Node 22 version for building.

```bash
cd watch
npm ci
node scripts/set-app-id.mjs YOUR_ZEPP_APP_ID
npm test
npm run build
```

Replace `YOUR_ZEPP_APP_ID` with the Mini App ID allocated to your own Zepp developer account. That account is separate from Tuya. Skip the ID change if your registered ID is already in the manifest. See `watch/README.md` for details.

For the official development installation flow:

```bash
npm run preview
```

Use the QR code generated by Zeus with the Zepp app's Developer Mode. Complete any Zepp developer login requested by the CLI. The watch is targeted at the Active Max device sources `10813697` and `10813699` and a 480 x 480 display.

Open the Mini App's settings in Zepp and set:

1. **Bridge URL:** the HTTPS address from step 2.
2. **App token:** the `GARAGE_APP_TOKEN` generated in step 1.

The Tuya Client Secret belongs only in the bridge environment. Open the watch app, wait for status, and check the visible demo indicator before trying the simulated controls. One successful status read is needed to identify the bridge mode before any command, including Stop; afterward Stop remains available during pending or uncertain movement requests. The percentage slider and `continue` action are outside the first watch screen.

## 4. Connect to Tuya in read-only mode

The owner has already confirmed that the cloud project can read the AM45's device details and specification in Central Europe. The program still needs the private values entered locally in `backend/.env`:

```dotenv
GARAGE_MODE=tuya
GARAGE_LIVE_COMMANDS_ENABLED=false
TUYA_BASE_URL=https://openapi.tuyaeu.com
TUYA_CLIENT_ID=your-project-client-id
TUYA_CLIENT_SECRET=your-project-client-secret
TUYA_DEVICE_ID=your-garage-device-id
```

Retain the previously generated `GARAGE_APP_TOKEN`. The bridge is deliberately restricted to the Central Europe Tuya endpoint verified for this project.

Recreate the service to pick up changes:

```bash
docker compose up -d --force-recreate
```

Reopen Garage to read the current status. The backend requests cloud online status and shadow properties, including their individual update timestamps. A missing or old position reading stays unknown or marked as a last report. `percent_control` is a requested target and is never substituted for `percent_state`.

If the shadow-properties endpoint is not authorized or returns unusable data, collect the sanitized error and review the project's API authorization before enabling movement. The successful metadata query does not establish access to every control/status endpoint.

## 5. Enable movement for supervised commissioning

When the bridge is reading the real motor successfully and someone can observe the door, set:

```dotenv
GARAGE_LIVE_COMMANDS_ENABLED=true
```

Recreate or restart the service and reopen Garage on the watch. Test one command at a time while observing the door. Check Open, Stop, and Close, and determine the actual physical meaning of 0% and 100% for this installation. Retain the existing motor limits and safety equipment.

The app reports command acceptance separately from telemetry. It does not infer that the door reached an endpoint just because the cloud returned success. On a timeout, it reports that the result is unknown and makes no automatic movement retry.

## Private bridge API

All `/api/v1/` operations require `Authorization: Bearer <GARAGE_APP_TOKEN>`.

| Method and route | Behavior |
| --- | --- |
| `GET /api/v1/garage` | Report mode, live-command setting, cloud online status, last reported position, timestamp, recent movement report, and fault field |
| `POST /api/v1/garage/commands` | Submit `open`, `stop`, `close`, or `set_position` with a unique UUID `request_id` and the displayed `expected_mode` |
| `GET /healthz` | Basic process health without credentials or device metadata |

Example request body to the bridge:

```json
{"action":"open","expected_mode":"mock","request_id":"10e24c8d-0f27-482d-9840-34b9ed8a32b1"}
```

Use a newly generated UUID for each deliberate new action. An uncertain retry of the same action must retain its original UUID and mode. Reusing a request ID with a different payload is rejected. The client never retries commands automatically. `expected_mode` must match the mode from the displayed status (`mock` or `tuya`); a mismatch requires a status refresh and a new deliberate action.

For percentage targeting, include an integer `position` from 0 through 100 and set `action` to `set_position`. Position values are accepted only with that action. A successful response's `accepted` field refers to cloud acceptance or mock simulation; inspect `mode` and separate status readings.

## Sources and limits

- [Zepp OS architecture and phone Side Service](https://docs.zepp.com/docs/guides/architecture/arc/)
- [Zepp OS supported devices](https://docs.zepp.com/docs/reference/related-resources/device-list/)
- [Zepp Side Service Fetch API](https://docs.zepp.com/docs/reference/side-service-api/fetch/)
- [Tuya project authorization](https://developer.tuya.com/en/docs/developer/apply-cloud-api-key?id=Kff30z8sv62ah)
- [Tuya API request signing](https://developer.tuya.com/en/docs/iot/new-singnature?id=Kbw0q34cs2e5g)
- [Tuya IoT Core API reference](https://developer.tuya.com/en/docs/cloud/device-connection-service?id=Kb0b8geg6o761)
- [Tuya cloud plans and quotas](https://developer.tuya.com/en/docs/iot/membership-service?id=K9m8k45jwvg9j)

Tuya cloud API entitlement, phone background execution, watch firmware behavior, connectivity, and the motor's physical response remain deployment dependencies. The source can be changed to use a different bridge later; this version intentionally uses the existing Tuya cloud connection.
