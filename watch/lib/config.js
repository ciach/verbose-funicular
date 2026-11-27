export const CLOSED_KEY = 'garage_closed_percent'
export const URL_KEY = 'garage_bridge_url'
export const TOKEN_KEY = 'garage_app_token'
export const CONFIG_ERROR_KEY = 'garage_config_error'

export function closedPercent(value) {
  if (value === 0 || value === '0') return 0
  if (value === 100 || value === '100') return 100
  return null
}

// No URL API is assumed in the phone's embedded JavaScript runtime.
// Only an HTTPS origin with an optional simple path prefix is accepted.
export function normalizeBackendUrl(value) {
  if (typeof value !== 'string') throw new Error('Enter the bridge HTTPS URL in Zepp settings.')
  const text = value.trim().replace(/\/+$/, '')
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([0-9]{1,5}))?(\/[a-z0-9/_-]*)?$/i.exec(text)
  if (!match || text.length > 300) {
    throw new Error('Use an HTTPS URL without a password, query or fragment.')
  }
  const labels = match[1].split('.')
  if (labels.some((label) => !label || label.length > 63 || /^-|-$/.test(label))) {
    throw new Error('The bridge hostname is invalid.')
  }
  if (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535)) {
    throw new Error('The bridge port is invalid.')
  }
  return text
}

export function normalizeAppToken(value) {
  if (typeof value !== 'string') throw new Error('Set the bridge app token in Zepp settings.')
  const token = value.trim()
  if (token.length < 32 || token.length > 512 || !/^[A-Za-z0-9._~-]+$/.test(token)) {
    throw new Error('Use the generated bridge token (at least 32 characters).')
  }
  return token
}

export function readConfig(storage) {
  return {
    baseUrl: normalizeBackendUrl(storage.getItem(URL_KEY)),
    token: normalizeAppToken(storage.getItem(TOKEN_KEY)),
  }
}

export function parseBody(response) {
  const body = typeof response.body === 'string' ? JSON.parse(response.body) : response.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('The bridge returned an invalid response.')
  }
  return body
}

export function validateStatus(value) {
  if (!value || (value.mode !== 'mock' && value.mode !== 'tuya')) {
    throw new Error('The bridge returned an invalid mode.')
  }
  const pct = value.position_percent
  return {
    mode: value.mode,
    live_commands_enabled: value.live_commands_enabled === true,
    online: typeof value.online === 'boolean' ? value.online : null,
    position_percent: typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null,
    closed_percent: [0, 100].includes(value.closed_percent) ? value.closed_percent : null,
    position_label: 'reported',
    work_state: value.work_state === 'opening' || value.work_state === 'closing' ? value.work_state : null,
    motor_fault: typeof value.motor_fault === 'boolean' ? value.motor_fault : null,
    observed_at: typeof value.observed_at === 'string' ? value.observed_at : null,
    queried_at: typeof value.queried_at === 'string' ? value.queried_at : null,
    status_fresh: value.status_fresh === true,
  }
}
