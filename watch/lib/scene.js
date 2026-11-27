export function lighting(hour) {
  if (hour < 5 || hour >= 21) return 'night'
  if (hour < 8 || hour >= 17) return 'twilight'
  return 'day'
}

export function doorScene(state, now, lastCommandAt) {
  const r = state.remote
  let label = ''
  if (state.connectionError) label = 'Phone or bridge offline'
  else if (!r) label = 'Reading door position'
  else if (state.uncertain) label = 'Check door and reopen app'
  else if (state.stopBusy || state.movementBusy) label = 'Sending command'
  else if (r.motor_fault) label = 'Motor fault'
  else if (r.online !== true) label = 'Motor unreachable'
  else if (r.position_percent === null) label = 'No position from Tuya'
  const closed = r && (r.mode === 'mock' ? 0 : r.closed_percent)
  if (!label && closed !== 0 && closed !== 100) label = 'Set closed % in Zepp'
  if (label) return { slats: null, label }

  const timestamp = Date.parse(r.observed_at)
  const dated = Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now
  if (lastCommandAt && (!dated || timestamp <= lastCommandAt)) {
    return { slats: null, label: 'Awaiting motor report' }
  }
  const open = Math.abs(r.position_percent - closed)
  const slats = open === 0 ? 19 : open === 100 ? 0 : Math.max(1, Math.min(18, Math.round(19 * (1 - open / 100))))
  const fresh = dated && r.status_fresh && now - timestamp <= 30000
  return { slats, label: fresh ? '' : 'Last report' }
}

// A visual estimate between motor reports. Only telemetry can show an endpoint.
export function travelFrame(travel, now) {
  if (travel.action === 'stop') return travel.start
  const direction = travel.action === 'open' ? -1 : 1
  const change = Math.max(0, now - travel.from) * 19 / 15000
  if (direction < 0) return Math.max(Math.min(0.35, travel.start), travel.start - change)
  return Math.min(Math.max(18.65, travel.start), travel.start + change)
}

export function watchScene(state, now, lastCommandAt) {
  const travel = state.travel
  if (!travel) return doorScene(state, now, lastCommandAt)
  return {
    slats: travelFrame(travel, now),
    label: travel.action === 'stop' ? 'Awaiting motor report' : 'Estimated movement',
  }
}
