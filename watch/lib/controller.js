import { validateStatus } from './config.js'

import { doorScene, watchScene } from './scene.js'

export const BLE_TIMEOUT_MS = 20000
let sequence = 0

// IDs deduplicate commands; they are not bearer tokens or other secrets.
// Zepp's hardware-random API starts at API_LEVEL 5.0, above Active Max 4.2.
export function requestId(now = Date.now(), random = Math.random) {
  let seed = now + (++sequence)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const digit = (Math.floor(random() * 16) + seed) % 16
    seed = Math.floor(seed / 16)
    return (char === 'x' ? digit : (digit & 3) | 8).toString(16)
  })
}

export class GarageController {
  constructor({ request, onChange, now = Date.now }) {
    this.request = request
    this.onChange = onChange
    this.now = now
    this.disposed = false
    this.lastCommandAt = 0
    this.operationSequence = 0
    this.activeUntil = now() + 120000
    this.fastUntil = 0
    this.nextRead = 0
    this.state = {
      checkedAt: null, before: null, action: null, phase: null,
      remote: null, message: 'Connecting through phone...',
      movementBusy: false, commandRejected: false, travel: null,
      stopBusy: false, refreshBusy: false, uncertain: false, connectionError: false,
    }
  }

  emit() { if (!this.disposed) this.onChange(this.state) }

  canMove() {
    const { remote, movementBusy, stopBusy, uncertain, connectionError } = this.state
    return !!remote && !movementBusy && !stopBusy && !uncertain && !connectionError &&
      remote.online === true && remote.motor_fault !== true &&
      (remote.mode === 'mock' || remote.live_commands_enabled)
  }

  tick() {
    const now = this.now()
    if (this.state.travel && now >= this.state.travel.until) this.state.travel = null
    if (now < this.activeUntil && now >= this.nextRead) return this.refresh()
  }

  resume() {
    this.activeUntil = this.now() + 120000
    return this.refresh()
  }

  async refresh() {
    const state = this.state
    if (this.disposed || state.refreshBusy || state.phase === 'sending' || state.uncertain) return
    const operation = this.operationSequence
    state.refreshBusy = true
    if (!state.remote) state.message = 'Reading reported status...'
    this.emit()
    try {
      const reply = await this.request({ method: 'GARAGE_STATUS' }, { timeout: BLE_TIMEOUT_MS })
      if (this.disposed || operation !== this.operationSequence) return
      if (!reply || !reply.ok) throw new Error('Status unavailable')
      this.applyStatus(validateStatus(reply.data))
    } catch (_) {
      if (!this.disposed && operation === this.operationSequence) {
        state.travel = null
        state.connectionError = true
      }
    } finally {
      if (!this.disposed && operation === this.operationSequence) {
        state.refreshBusy = false
        const now = this.now()
        this.nextRead = now + (now + 2000 <= this.fastUntil ? 2000 : 15000)
        this.emit()
      }
    }
  }

  applyStatus(remote) {
    const now = this.now()
    const state = this.state
    const previous = state.remote
    const stamp = Date.parse(remote.observed_at)
    // Discard invalid dates permanently, even if the watch clock later catches up.
    if (!(stamp > 0 && stamp <= now) || remote.position_percent === null) {
      remote.observed_at = null
      remote.status_fresh = false
    }
    if (previous && previous.mode !== remote.mode) {
      state.action = state.phase = state.travel = state.before = null
      state.commandRejected = false
      this.lastCommandAt = 0
    } else if (previous && previous.observed_at &&
               (!remote.observed_at || stamp < Date.parse(previous.observed_at))) {
      // Keep the position only. Faults and availability always come from this read.
      remote.position_percent = previous.position_percent
      remote.observed_at = previous.observed_at
      remote.status_fresh = false
    }
    state.remote = remote
    state.checkedAt = now
    state.connectionError = false
    const observed = Date.parse(remote.observed_at)
    if (state.phase === 'accepted' && observed > this.lastCommandAt) {
      state.phase = 'reported'
      state.message = 'Newer position reported'
    }
    if (!state.action) state.message = remote.mode === 'mock' ? 'Demo only' : 'Ready'
    const travel = state.travel
    if (!travel) return
    const report = doorScene(state, now, this.lastCommandAt)
    if (!remote.online || remote.motor_fault || now >= travel.until) {
      state.travel = null
    } else if (observed > travel.stamp) {
      const endpoint = travel.action === 'open' ? 0 : 19
      state.travel = travel.action === 'stop' || report.slats === null || report.slats === endpoint ? null
        : { ...travel, start: report.slats, from: now, stamp: observed }
    }
  }

  move(action) {
    if (this.disposed || !['open', 'close'].includes(action) || !this.canMove()) return
    return this.send(action, this.state.remote.mode)
  }

  async stop() {
    if (this.disposed || this.state.stopBusy) return
    return this.send('stop', this.state.remote && this.state.remote.mode)
  }

  async send(action, expectedMode) {
    const stop = action === 'stop'
    if (this.disposed || (stop ? this.state.stopBusy : this.state.movementBusy)) return
    if (!['mock', 'tuya'].includes(expectedMode)) {
      this.state.message = 'Waiting for bridge status.'
      this.emit()
      return
    }
    const now = this.now()
    this.activeUntil = now + 120000
    this.state.before = this.state.remote.position_percent
    this.state.action = action
    this.state.phase = 'sending'
    // The pre-command read belongs to the old operation and cannot delay this one.
    this.state.refreshBusy = false
    const prior = watchScene(this.state, now, this.lastCommandAt)
    // With no calibrated reading the midpoint is illustrative, never measured.
    this.state.travel = stop && prior.slats === null ? null : {
      action, start: prior.slats === null ? 9.5 : prior.slats,
      mode: expectedMode, from: now, until: now + 30000, stamp: now,
    }
    if (stop) this.state.stopBusy = true
    else this.state.movementBusy = true
    this.state.commandRejected = false
    this.lastCommandAt = now
    const currentOperation = ++this.operationSequence
    this.state.message = 'Sending ' + action + '...'
    this.emit()
    try {
      const reply = await this.request({
        method: 'GARAGE_COMMAND',
        params: { action, request_id: requestId(this.now()), expected_mode: expectedMode, issued_at_ms: this.now() },
      }, { timeout: BLE_TIMEOUT_MS })
      if (this.disposed || currentOperation !== this.operationSequence) return
      if (!reply || (!reply.ok && (!reply.error || reply.error.outcome_unknown))) {
        this.state.uncertain = true
      } else if (!reply.ok || !reply.data.accepted) {
        this.state.commandRejected = true
        this.state.phase = 'rejected'
        this.state.message = action + ' rejected'
      } else {
        this.state.phase = 'accepted'
        this.state.message = action + ' accepted - waiting for report'
      }
    } catch (_) {
      if (!this.disposed && currentOperation === this.operationSequence) this.state.uncertain = true
    } finally {
      if (stop) this.state.stopBusy = false
      else this.state.movementBusy = false
      if (!this.disposed && currentOperation === this.operationSequence) {
        if (this.state.uncertain) {
          this.state.phase = 'unknown'
          this.state.message = 'Check door and reopen app'
        }
        if (this.state.uncertain || this.state.commandRejected) this.state.travel = null
        this.fastUntil = this.now() + 45000
        this.emit()
        this.refresh()
      } else this.emit()
    }
  }

  destroy() {
    this.disposed = true
    // In-flight HTTP cannot be recalled; no queued/repeated movement is created.
  }
}
