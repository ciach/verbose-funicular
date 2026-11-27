import assert from 'node:assert/strict'
import test from 'node:test'
import { TOKEN_KEY, URL_KEY, normalizeBackendUrl, normalizeAppToken } from '../lib/config.js'
import { createBridgeHandler } from '../lib/bridge.js'

const UUID = '2482a317-ac00-40a2-bb42-60fd6dc8f2b7'
const token = 'a'.repeat(43)
const store = { getItem(key) { return key === URL_KEY ? 'https://garage.example.com' : key === TOKEN_KEY ? token : null } }
const status = { mode: 'mock', online: true, position_percent: 42, status_fresh: false, observed_at: null, live_commands_enabled: false }
const req = { method: 'GARAGE_COMMAND', params: { action: 'open', request_id: UUID, expected_mode: 'mock', issued_at_ms: 10000 } }

test('HTTPS configuration rejects credential leaks and ambiguous destinations', () => {
  assert.equal(normalizeBackendUrl(' https://garage.example.com:8443/base/ '), 'https://garage.example.com:8443/base')
  for (const value of ['http://garage.example.com', 'https://user:pass@garage.example.com', 'https://garage.example.com?token=x', 'https://garage.example.com#x', 'https://garage.example.com\\@evil.test', 'https://garage..example.com', 'https://garage.example.com:65536', 'https://garage.example.com/../elsewhere']) {
    assert.throws(() => normalizeBackendUrl(value), undefined, value)
  }
  assert.equal(normalizeAppToken(token), token)
  assert.throws(() => normalizeAppToken('short'))
  assert.throws(() => normalizeAppToken(token + '\r\nx: y'))
})

for (const asString of [false, true]) {
  test('Zepp fetch body is accepted as ' + (asString ? 'JSON text' : 'object'), async () => {
    let called
    const handler = createBridgeHandler({ storage: store, fetchFn: async (options) => {
      called = options
      return { status: 200, body: asString ? JSON.stringify(status) : status }
    } })
    const result = await handler({ method: 'GARAGE_STATUS' })
    assert.equal(result.ok, true)
    assert.equal(result.data.position_percent, 42)
    assert.equal(result.data.observed_at, null)
    assert.equal(called.headers.Authorization, 'Bearer ' + token)
    assert.equal(called.url, 'https://garage.example.com/api/v1/garage')
    assert.equal(called.method, 'GET')
  })
}

test('command sends the allowlisted body exactly once and preserves its ID', async () => {
  let calls = 0
  let body
  const handler = createBridgeHandler({ storage: store, now: () => 10000, fetchFn: async (options) => {
    calls++
    body = JSON.parse(options.body)
    return { status: 200, body: { request_id: UUID, accepted: true, mode: 'mock', duplicate: false } }
  } })
  const result = await handler(req)
  assert.equal(calls, 1)
  assert.deepEqual(body, { action: 'open', request_id: UUID, expected_mode: 'mock' })
  assert.equal(result.data.accepted, true)
})

test('late Bluetooth commands and unsupported actions never reach HTTPS', async () => {
  let calls = 0
  const handler = createBridgeHandler({ storage: store, now: () => 30000, fetchFn: async () => { calls++ } })
  assert.equal((await handler(req)).error.code, 'EXPIRED')
  assert.equal((await handler({ ...req, params: { ...req.params, action: 'continue' } })).error.code, 'BAD_REQUEST')
  assert.equal(calls, 0)
})

test('a timed-out POST has unknown outcome and late resolution causes no retry', async () => {
  let calls = 0
  let timeout
  let completeFetch
  const handler = createBridgeHandler({
    storage: store, now: () => 10000,
    setTimer: (fn) => { timeout = fn; return 1 }, clearTimer: () => {},
    fetchFn: () => { calls++; return new Promise((resolve) => { completeFetch = resolve }) },
  })
  const pending = handler(req)
  await Promise.resolve()
  timeout()
  const result = await pending
  assert.equal(result.error.outcome_unknown, true)
  completeFetch({ status: 200, body: { request_id: UUID, accepted: true, mode: 'mock' } })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls, 1)
  assert.equal(result.ok, false)
})

test('backend live-disabled and pending-duplicate states remain distinct', async () => {
  const disabled = createBridgeHandler({ storage: store, now: () => 10000, fetchFn: async () => ({ status: 403, body: {} }) })
  assert.equal((await disabled(req)).error.code, 'DISABLED')
  const pending = createBridgeHandler({ storage: store, now: () => 10000, fetchFn: async () => ({ status: 202, body: { request_id: UUID, mode: 'tuya', accepted: false, duplicate: true } }) })
  assert.equal((await pending(req)).error.outcome_unknown, true)
})

test('unknown HTTP status or mismatched acknowledgement is not called success', async () => {
  for (const response of [
    { body: status },
    { status: 200, body: { request_id: 'wrong-id', accepted: true, mode: 'tuya' } },
    { status: 200, body: '<html>login</html>' },
  ]) {
    const handler = createBridgeHandler({ storage: store, now: () => 10000, fetchFn: async () => response })
    assert.equal((await handler(req)).ok, false)
  }
})
