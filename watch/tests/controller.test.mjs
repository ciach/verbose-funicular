import assert from 'node:assert/strict'
import test from 'node:test'
import { GarageController, requestId } from '../lib/controller.js'

const remote = { mode: 'mock', online: true, position_percent: 10, observed_at: null, status_fresh: false, motor_fault: false, live_commands_enabled: false }
function harness(commandReply = async (request) => ({ ok: true, data: { accepted: true, mode: 'mock', request_id: request.params.request_id } })) {
  const requests = []
  const controller = new GarageController({
    request: async (request) => {
      requests.push(request)
      return request.method === 'GARAGE_STATUS' ? { ok: true, data: remote } : commandReply(request)
    },
    onChange: () => {}, now: () => 10000,
  })
  return { controller, requests }
}

test('Up and Down each send one command on the first tap in the displayed mode', async () => {
  const { controller, requests } = harness()
  await controller.move('open')
  await controller.refresh()
  assert.deepEqual(requests.map(r => r.method), ['GARAGE_STATUS'])
  await controller.move('open')
  await controller.move('close')
  assert.deepEqual(requests.slice(1).filter(r => r.params).map(r => [r.params.action, r.params.expected_mode]),
    [['open', 'mock'], ['close', 'mock']])
  assert.equal(controller.state.remote.position_percent, 10)
})

test('STOP can be submitted while OPEN remains pending', async () => {
  const completions = {}
  const { controller, requests } = harness((request) => new Promise((resolve) => { completions[request.params.action] = resolve }))
  await controller.refresh()
  const open = controller.move('open')
  await controller.move('close')
  const stop = controller.stop()
  await controller.stop()
  assert.equal(controller.state.movementBusy, true)
  assert.equal(controller.state.stopBusy, true)
  assert.deepEqual(requests.slice(1).map((r) => r.params.action), ['open', 'stop'])
  completions.stop({ ok: true, data: { accepted: true, mode: 'mock' } })
  await stop
  completions.open({ ok: true, data: { accepted: true, mode: 'mock' } })
  await open
  assert.match(controller.state.message, /stop accepted/)
  assert.equal(controller.state.remote.position_percent, 10)
})

test('unknown outcome blocks further movement across automatic status checks, with no retry', async () => {
  const { controller, requests } = harness(async () => { throw new Error('timeout') })
  await controller.refresh()
  await controller.move('open')
  assert.equal(controller.state.uncertain, true)
  await controller.move('open')
  assert.equal(requests.length, 2)
  await controller.refresh()
  assert.equal(controller.state.uncertain, true)
  assert.equal(requests.length, 2)
})

test('live-disabled, offline and fault responses prevent movement but not STOP', async () => {
  for (const change of [{ mode: 'tuya', live_commands_enabled: false }, { online: false }, { motor_fault: true }]) {
    const { controller, requests } = harness()
    controller.state.remote = { ...remote, ...change }
    await controller.move('open')
    assert.equal(requests.length, 0)
    await controller.stop()
    assert.equal(requests[0].params.action, 'stop')
  }
})

test('leaving the app prevents movement', async () => {
  const { controller, requests } = harness()
  await controller.refresh()
  controller.destroy()
  await controller.move('open')
  await controller.stop()
  assert.equal(requests.length, 1)
})

test('idempotency IDs are unique and UUIDv4 formatted', () => {
  const ids = Array.from({ length: 1000 }, () => requestId())
  assert.equal(new Set(ids).size, 1000)
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('travel animates between reports, reverses, freezes on Stop, and yields to the next position', async () => {
  const { watchScene } = await import('../lib/scene.js')
  let now = 10000
  const reading = { ...remote, position_percent: 0, observed_at: new Date(now).toISOString() }
  const controller = new GarageController({
    now: () => now, onChange: () => {},
    request: async req => ({ ok: true, data: req.method === 'GARAGE_STATUS' ? reading : { accepted: true, mode: 'mock' } }),
  })
  const frame = () => watchScene(controller.state, now, controller.lastCommandAt)
  await controller.refresh()
  await controller.move('open')
  now += 3000
  const opening = frame().slats
  assert.ok(opening < 19 && opening > 0)
  await controller.move('close')
  assert.equal(frame().slats, opening)
  now += 1000
  assert.ok(frame().slats > opening)
  await controller.stop()
  const stopped = frame().slats
  now += 1000
  assert.equal(frame().slats, stopped)
  reading.position_percent = 50
  reading.observed_at = new Date(now).toISOString()
  await controller.refresh()
  assert.equal(controller.state.travel, null)
  assert.equal(frame().slats, 10)
})
