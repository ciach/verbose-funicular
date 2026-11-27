# A-OK AM45 Plus Block Wi-Fi command mapping

The mappings below come from the device specification supplied by the owner on 22 November 2026. A sanitized copy is in `fixtures/tuya-specification.json`. It contains no device identifiers, credentials, network addresses, or location data.

## Supported controls

| User action | Tuya code | Tuya value | This prototype |
| --- | --- | --- | --- |
| Open | `control` | `"open"` | Watch and bridge |
| Stop | `control` | `"stop"` | Watch and bridge |
| Close | `control` | `"close"` | Watch and bridge |
| Set a target percentage | `percent_control` | Integer `0` through `100` | Bridge endpoint; no slider in the initial watch screen |
| Continue | `control` | `"continue"` | Listed by the device; deliberately outside this prototype's action allowlist |

The official cloud endpoint is:

```http
POST /v1.0/iot-03/devices/{device_id}/commands
```

For example, an opening command has this body:

```json
{"commands":[{"code":"control","value":"open"}]}
```

This is a live movement command if sent to Tuya with valid authorization. The packaged bridge starts in mock mode; live Tuya commands require a separate explicit configuration flag. The watch sends commands to the bridge and never stores the Tuya Client Secret.

## Reported status

| Field | Meaning and interpretation |
| --- | --- |
| `percent_state` | The motor's reported position percentage. It is not an independent door sensor. Check the actual direction and endpoints during supervised commissioning. |
| `percent_control` | A requested target percentage. Do not display this as observed position. |
| `control` | A control state or last reported command. It does not prove that movement completed. |
| `work_state` | Only `opening` and `closing` are defined. There is no stopped or idle value in the supplied specification; display it as a last movement report, not definitive current motion. |
| `fault` | Bitmap whose first bit is labeled `motor_fault`. Bit zero is interpreted as a motor fault when set; a missing property remains unknown. |

The `status` array in the specification describes possible values. It contains no live measurements. The bridge queries device details for cloud online status and shadow properties for actual values and their per-property timestamps.

A successful command response means the cloud accepted the request. The app refreshes reported telemetry separately. A request timeout leaves the movement outcome unknown; the bridge does not automatically repeat the control POST.

## Sources

- [Tuya: get device specification](https://developer.tuya.com/en/docs/cloud/68c2e82f73?id=Kag2ybtxwlb9w)
- [Tuya: send commands](https://developer.tuya.com/en/docs/cloud/e2512fb901?id=Kag2yag3tiqn5)
- [Tuya: query properties, including per-property update times](https://developer.tuya.com/en/docs/cloud/116cc8bf6f?id=Kcp2kwfrpe719)
- [A-OK AM45 Plus Block Wi-Fi manual](https://a-okmotors.com/wp-content/uploads/2026/02/instrucciones-am-45-plus-block-wifi-a-ok.pdf)

Documentation checked on 22 November 2026. Live command acceptance and the physical meaning of percentage endpoints still need verification on the owner's motor.
