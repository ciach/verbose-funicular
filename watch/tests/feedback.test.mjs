import test from 'node:test'
import assert from 'node:assert/strict'
import { GarageController } from '../lib/controller.js'
import { feedback } from '../lib/scene.js'

function reading(position = 35, time = 79000) {
  return { ok: true, data: { mode: 'mock', online: true, position_percent: position,
    observed_at: new Date(time).toISOString(), status_fresh: true } }
}

function setup() {
  const clock = { now: 100000, reads: 0, read: () => reading() }
  const controller = new GarageController({
    now: () => clock.now, onChange: () => {},
    request: req => {
      if (req.params) return { ok: true, data: { accepted: true } }
      clock.reads++
      return clock.read()
    },
  })
  return { clock, controller, state: controller.state }
}

test('accepted keeps the baseline, and only telemetry updates the reported number', async () => {
  const { clock, controller, state } = setup()
  await controller.tick()
  const pending = controller.move('open')
  assert.equal(state.message, 'Sending open...')
  await pending
  assert.equal(clock.reads, 2)
  assert.equal(state.phase, 'accepted')
  assert.equal(feedback(state, clock.now).ages, 'Checked 0s / Report 21s')
  clock.now += 2000
  clock.read = () => reading(59, clock.now)
  await controller.tick()
  const lines = feedback(state, clock.now)
  assert.equal(lines.before, 'Before command: 35%')
  assert.equal(lines.report, 'Demo Reported 59%')
  assert.equal(lines.message, 'Newer position reported')
})

test('fast polling waits two seconds after completion, then slows and pauses', async () => {
  const { clock, controller, state } = setup()
  await controller.tick()
  const slow = Promise.withResolvers()
  clock.read = () => slow.promise
  await controller.move('open')
  clock.now += 6000
  await controller.tick()
  assert.equal(clock.reads, 2)
  slow.resolve(reading())
  await slow.promise
  clock.read = () => reading()
  clock.now += 1999
  await controller.tick()
  assert.equal(clock.reads, 2)
  clock.now++
  await controller.tick()
  assert.equal(clock.reads, 3)
  clock.now = 144000
  await controller.tick()
  assert.equal(state.travel, null)
  assert.equal(controller.nextRead, 159000)
  clock.now = 220000
  await controller.tick()
  assert.equal(clock.reads, 4)
  await controller.resume()
  assert.equal(clock.reads, 5)
})

test('a late status cannot replace the immediate post-command read', async () => {
  const { clock, controller, state } = setup()
  await controller.tick()
  const old = Promise.withResolvers()
  clock.read = () => old.promise
  const pending = controller.refresh()
  clock.read = () => reading(40, 100000)
  await controller.move('open')
  old.resolve(reading(90))
  await pending
  assert.equal(state.remote.position_percent, 40)
  assert.equal(state.phase, 'accepted')
})

test('a late OPEN timeout leaves STOP feedback intact', async () => {
  const { controller, state } = setup()
  await controller.tick()
  const open = Promise.withResolvers()
  const request = controller.request
  controller.request = req => req.params?.action === 'open' ? open.promise : request(req)
  const pending = controller.move('open')
  await controller.stop()
  open.reject(new Error('timeout'))
  await pending
  assert.equal(state.uncertain, false)
  assert.match(state.message, /stop accepted/)
})

test('older and future reports cannot hide a new fault or block the next valid position', async () => {
  const { clock, controller, state } = setup()
  await controller.tick()
  for (const stamp of [70000, 200000]) {
    const reply = reading(99, stamp)
    reply.data.motor_fault = true
    clock.read = () => reply
    await controller.refresh()
    assert.equal(state.remote.position_percent, 35)
    assert.equal(controller.canMove(), false)
  }
  clock.read = () => reading(59, 95000)
  await controller.refresh()
  assert.equal(state.remote.position_percent, 59)
})

test('failed reads leave both the last success time and command result intact', async () => {
  const { clock, controller, state } = setup()
  await controller.tick()
  await controller.move('open')
  clock.now += 2000
  clock.read = () => ({ ok: false })
  await controller.tick()
  assert.equal(state.connectionError, true)
  assert.equal(state.phase, 'accepted')
  assert.equal(feedback(state, clock.now).ages, 'Checked 2s / Report 23s')
})
