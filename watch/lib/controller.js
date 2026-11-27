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
    this.state = {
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

  async refresh() {
    if (this.disposed || this.state.refreshBusy || this.state.movementBusy || this.state.stopBusy || this.state.uncertain) return
    const operation = this.operationSequence
    this.state.refreshBusy = true
    if (!this.state.remote) this.state.message = 'Reading reported status...'
    this.emit()
    try {
      const reply = await this.request({ method: 'GARAGE_STATUS' }, { timeout: BLE_TIMEOUT_MS })
      if (this.disposed || operation !== this.operationSequence) return
      if (!reply || !reply.ok) throw new Error(reply && reply.error ? reply.error.message : 'Phone connection unavailable.')
      this.state.remote = validateStatus(reply.data)
      this.state.commandRejected = false
      this.state.connectionError = false
      const travel = this.state.travel
      if (travel) {
        const now = this.now()
        const remote = this.state.remote
        const report = doorScene(this.state, now, this.lastCommandAt)
        const stamp = Date.parse(remote.observed_at)
        if (!remote.online || remote.motor_fault || remote.mode !== travel.mode || now >= travel.until) {
          this.state.travel = null
        } else if (report.slats !== null && stamp > travel.stamp) {
          const endpoint = travel.action === 'open' ? 0 : 19
          this.state.travel = travel.action === 'stop' || report.slats === endpoint ? null
            : { ...travel, start: report.slats, from: now, stamp }
        }
      }
      const remote = this.state.remote
      this.state.message = remote.motor_fault ? 'Motor reports a fault.'
          : remote.online !== true ? 'Motor offline or unreachable.'
          : remote.mode === 'mock' ? 'Demo only. No physical movement.'
          : !remote.live_commands_enabled ? 'Live controls disabled on server.'
          : 'Ready'
    } catch (error) {
      if (!this.disposed && operation === this.operationSequence) {
        this.state.travel = null
        this.state.connectionError = true
        this.state.message = error.message || 'Phone connection unavailable.'
      }
    } finally {
      this.state.refreshBusy = false
      this.emit()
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
      if (this.disposed) return
      if (!reply || !reply.ok) {
        const failure = reply && reply.error
        if (!failure || failure.outcome_unknown) {
          this.state.uncertain = true
          this.state.message = currentOperation === this.operationSequence && failure ? failure.message : 'Result unknown. Check door; then reopen Garage.'
        } else if (currentOperation === this.operationSequence) {
          this.state.commandRejected = true
          this.state.message = failure.message
        }
      } else if (currentOperation === this.operationSequence) {
        this.state.commandRejected = !reply.data.accepted
        this.state.message = reply.data.accepted
          ? (reply.data.mode === 'mock' ? 'Demo ' : '') + action + ' accepted.\nPosition not confirmed.'
          : 'Command not accepted.'
        // Acknowledgement never alters the last observed position or movement.
      }
    } catch (_) {
      if (!this.disposed) {
        this.state.uncertain = true
        this.state.message = 'Result unknown.\nCheck door; then reopen Garage.'
      }
    } finally {
      if (this.state.uncertain || this.state.commandRejected) this.state.travel = null
      if (stop) this.state.stopBusy = false
      else this.state.movementBusy = false
      this.emit()
    }
  }

  destroy() {
    this.disposed = true
    // In-flight HTTP cannot be recalled; no queued/repeated movement is created.
  }
}
