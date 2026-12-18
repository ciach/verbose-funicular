# Garage for Amazfit Active Max

Zepp OS 5.0 Mini App targeting API level 4.2, with a phone Side Service. Only the bridge token is entered in
the Zepp settings page. Tuya credentials remain on the Python server.

## Build and install

Use Node.js 22 for this pinned Zeus CLI release. The source was built successfully
with Node 22.24.0 and `@zeppos/zeus-cli` 1.10.2. Node 24 hit a dependency loader error
in this environment, so it is not the validated build runtime.

```bash
npm ci
node scripts/set-app-id.mjs YOUR_ZEPP_APP_ID
npm test
npm run build
npm run preview
```

The manifest uses app ID `1138076`. Only change it if a different ID was allocated
to your own Mini App at https://developer.zepp.com/ before installing or publishing.
Your Zepp developer account is separate from the Tuya developer account.

Use Zepp's Developer Mode and scan the preview QR code in the paired Zepp phone app.
`zeus preview` requires your Zepp account and network access. It uploads a developer
preview; it does not publish an App Store release. Follow the root README for the
bridge configuration first. The Python bridge needs trusted HTTPS reachable from
the phone. This app intentionally rejects plain HTTP, including private LAN HTTP.

Open **Garage settings** in Zepp and enter the bridge base URL and `GARAGE_APP_TOKEN`.
The token editor does not re-display a saved token. Zepp settings storage is used;
it is not represented as a hardware-backed keychain. Use a dedicated bridge token,
not your Tuya Client Secret. Reopen Garage on the watch after changing settings.

## Door background

Open `preview/garage.html` from the project root in a desktop browser to try the design offline. Its controls simulate movement and the lighting selector overrides the local clock.

On the phone, set **Garage settings → Door background → Fully closed percentage** after observing the closed door and its Tuya reading. Either endpoint can mean closed on a live installation. Demo mode uses 0% closed. The watch draws the roller shutter from fresh reported position, and uses a plain face for unverified position. A tap alone never changes the shutter to an endpoint.

## Behavior

- Up, Stop and Down send their commands on the first tap. Opening the screen reads status, then the watch checks every 15 seconds until two minutes of inactivity. Tap the reported value to resume. After commands, reads start immediately and repeat two seconds after responses for 45 seconds.
- STOP is a separate request and remains usable while a movement request is pending.
  It is a network control, not a hardwired emergency stop or a guarantee that a
  physical door has stopped. Local door controls remain the authoritative fallback.
- No command is retried automatically. Every command has a UUID-formatted
  idempotency ID. IDs use time, a counter and `Math.random` on API 4.2; they are not
  authentication secrets. A delayed Bluetooth command is rejected by the phone if
  more than 15 seconds old. Keep watch/phone clocks synchronized.
- The phone times out after 14 seconds; the watch BLE request has a 20-second
  timeout. The phone's Fetch API cannot cancel an in-flight network request, so
  timeout means **outcome unknown**. Check the door physically before reopening Garage and sending another command.
- The side dot is green when live controls are ready, blue in demo, amber while connecting or sending, and red for a blocked or failed operation. It represents controls only.
- Every command carries `expected_mode` from the mode shown when tapped.
  The server rejects a mismatch, so an old DEMO screen cannot move a real door after
  changing server configuration. STOP uses the last known mode; Open Garage to load the current mode.

## Validation boundary

Node tests cover configuration validation, the actual Side Service request handler,
timeouts/no retries, single-tap movement, mode checks, command ordering and STOP overlap.
All 25 tests pass. The official `zeus build` completed successfully and generated
the 0.2.0 `.zab` archive in `dist/`. This verifies
bundling, QuickJS compilation and manifest compatibility. Real Bluetooth, phone background behavior,
settings UI and screen rendering still require a paired Active Max hardware test.

## Official references

- https://docs.zepp.com/docs/reference/related-resources/device-list/
- https://docs.zepp.com/docs/reference/app-json/
- https://github.com/zepp-health/zeppos-samples/tree/main/application/4.0/fetch-api
- https://github.com/zepp-health/zml
- https://docs.zepp.com/docs/reference/side-service-api/fetch/
- https://docs.zepp.com/docs/reference/side-service-api/settings-storage/
- https://docs.zepp.com/docs/reference/app-settings-api/ui/textinput/
- https://docs.zepp.com/docs/reference/device-app-api/newAPI/ui/widget/BUTTON/
- https://docs.zepp.com/docs/guides/tools/cli/cli-usage/
