import test from 'node:test'
import assert from 'node:assert/strict'
import { doorScene, lighting } from '../lib/scene.js'

function reportedSlats(...args) { return doorScene(...args).slats }
function visibleSlats(...args) {
  const scene = doorScene(...args)
  return scene.label ? null : scene.slats
}

test('the shutter uses only fresh reported positions with known orientation', () => {
  const now = Date.now()
  const remote = { online: true, mode: 'tuya', closed_percent: 100, status_fresh: true,
    position_percent: 100, observed_at: new Date(now).toISOString() }
  const count = (patch, time = now, last = 0) => visibleSlats({ remote: { ...remote, ...patch } }, time, last)
  assert.equal(count({}), 19)
  assert.equal(count({ position_percent: 0 }), 0)
  assert.equal(count({ position_percent: 50 }), 10)
  assert.equal(count({ closed_percent: 0 }), 0)
  assert.equal(count({ closed_percent: null }), null)
  assert.equal(count({}, now + 30001), null)
  assert.equal(count({}, now, now), null)
  assert.equal(count({ status_fresh: false }), null)
  assert.equal(count({ position_percent: null }), null)
  assert.equal(count({ online: false }), null)
  assert.equal(count({ mode: 'mock', position_percent: 0, closed_percent: null }), 19)
})
test('lighting follows the local hour', () => {
  assert.deepEqual([4,5,8,17,21].map(lighting), ['night','twilight','day','twilight','night'])
})

test('an older calibrated reading can be shown as historical until a command supersedes it', () => {
  const state = {remote: {online: true, mode: 'tuya', closed_percent: 100, position_percent: 0,
    observed_at: new Date(1000).toISOString(), status_fresh: false}}
  assert.equal(reportedSlats(state, 60000, 0), 0)
  assert.equal(visibleSlats(state, 60000, 0), null)
  assert.equal(reportedSlats(state, 60000, 1001), null)
})

test('an undated motor position is historical and cannot confirm a movement', () => {
  const state = {remote: {online: true, mode: 'tuya', closed_percent: 0, position_percent: 100, observed_at: null}}
  assert.deepEqual(doorScene(state, 60000, 0), { slats: 0, label: 'Last report' })
  assert.deepEqual(doorScene(state, 60000, 50000), { slats: null, label: 'Awaiting motor report' })
  state.remote.closed_percent = null
  assert.deepEqual(doorScene(state, 60000, 0), { slats: null, label: 'Set closed % in Zepp' })
})
