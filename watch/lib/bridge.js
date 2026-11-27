import { CLOSED_KEY, closedPercent, parseBody, readConfig, validateStatus } from './config.js'

export const FETCH_TIMEOUT_MS = 14000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ACTIONS = ['open', 'stop', 'close']

function knownFailure(message, code = 'BRIDGE_ERROR', outcomeUnknown = false) {
  return { ok: false, error: { code, message, outcome_unknown: outcomeUnknown } }
}

function statusFailure(status, command) {
  if (status === 401) return knownFailure('Check the bridge token in Zepp settings.', 'AUTH')
  if (status === 409) return knownFailure('Command conflict. Check the door and refresh.', 'CONFLICT', command)
  if (status === 403 || status === 423) return knownFailure('Live controls are disabled on the bridge.', 'DISABLED')
  if (status === 429) return knownFailure('Bridge busy. Check the door before trying again.', 'BUSY', command)
  if (status >= 400 && status < 500) return knownFailure('Bridge rejected the request. Check its configuration.', 'REJECTED')
  return knownFailure(command ? 'Result unknown. Check the door; then reopen Garage.' : 'Bridge unavailable. Reopen Garage.', 'UPSTREAM', command)
}

// The phone API cannot abort fetch. Resolve only once on deadline and ignore late
// fetch responses; NEVER retry a control POST automatically.
export function createBridgeHandler({ storage, fetchFn, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  return async function handle(req) {
    const command = req && req.method === 'GARAGE_COMMAND'
    if (!req || (!command && req.method !== 'GARAGE_STATUS')) return knownFailure('Unsupported operation.', 'BAD_REQUEST')
    let config
    try { config = readConfig(storage) } catch (error) { return knownFailure(error.message, 'SETTINGS') }

    let body
    if (command) {
      const params = req.params || {}
      if (!ACTIONS.includes(params.action) || !UUID.test(params.request_id || '') || !['mock', 'tuya'].includes(params.expected_mode)) {
        return knownFailure('Invalid garage command.', 'BAD_REQUEST')
      }
      // A Bluetooth message delayed while the phone was unreachable must not
      // become a surprise command later. The watch clock is normally phone-synced.
      const age = now() - params.issued_at_ms
      if (!Number.isFinite(age) || age > 15000 || age < -30000) {
        return knownFailure('Command expired. Check phone/watch time and try again.', 'EXPIRED')
      }
      body = JSON.stringify({ action: params.action, request_id: params.request_id, expected_mode: params.expected_mode })
    }

    return new Promise((resolve) => {
      let settled = false
      let timer
      const finish = (value) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimer(timer)
        resolve(value)
      }
      timer = setTimer(() => finish(knownFailure(
        command ? 'Result unknown. Check the door; then reopen Garage.' : 'Connection timed out. Reopen Garage.',
        'TIMEOUT', command,
      )), FETCH_TIMEOUT_MS)
      const options = {
        url: config.baseUrl + '/api/v1/garage' + (command ? '/commands' : ''),
        method: command ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      }
      if (command) options.body = body
      Promise.resolve().then(() => fetchFn(options)).then((response) => {
        if (settled) return
        if (!response || typeof response.status !== 'number' || response.status < 200 || response.status >= 300) {
          finish(statusFailure(response && response.status, command))
          return
        }
        try {
          const result = parseBody(response)
          if (!command) {
            const closed = storage.getItem(CLOSED_KEY)
            const status = validateStatus(result)
            status.closed_percent = closedPercent(closed)
            finish({ ok: true, data: status })
          } else if (result.request_id !== req.params.request_id || typeof result.accepted !== 'boolean' || (result.mode !== 'mock' && result.mode !== 'tuya')) {
            finish(knownFailure('Result unknown. Check the door; then reopen Garage.', 'INVALID_RESPONSE', true))
          } else if (response.status === 202 && result.accepted === false) {
            finish(knownFailure('An earlier command may still run. Check the door; then reopen Garage.', 'PENDING', true))
          } else {
            // Deliberately exclude arbitrary server text, URLs and debug traces.
            finish({ ok: true, data: {
              request_id: result.request_id,
              mode: result.mode,
              accepted: result.accepted,
              duplicate: result.duplicate === true,
              message: result.accepted ? 'Command accepted; position not confirmed.' : 'Command not accepted.',
            } })
          }
        } catch (_) {
          finish(knownFailure(command ? 'Result unknown. Check the door; then reopen Garage.' : 'Invalid bridge response.', 'INVALID_RESPONSE', command))
        }
      }).catch(() => finish(knownFailure(
        command ? 'Result unknown. Check the door; then reopen Garage.' : 'Phone or bridge connection unavailable.',
        'NETWORK', command,
      )))
    })
  }
}
