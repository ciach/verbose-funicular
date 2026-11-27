import { BaseSideService } from '@zeppos/zml/base-side'
import { createBridgeHandler } from '../lib/bridge.js'

AppSideService(BaseSideService({
  onInit() {
    this.handleGarageRequest = createBridgeHandler({
      storage: settings.settingsStorage,
      fetchFn: (options) => fetch(options),
    })
  },
  onRequest(req, res) {
    // Only these two allowlisted methods reach our bridge. Tuya credentials
    // never enter the Side Service or cross the Bluetooth connection.
    let responded = false
    const respond = (reply) => {
      if (responded) return
      responded = true
      // The watch can leave the page while HTTP is in flight. A dead BLE
      // response route must not cause another response or another POST.
      try { res(null, reply) } catch (_) { /* already responded / disconnected */ }
    }
    this.handleGarageRequest(req).then(respond, () => {
      respond({ ok: false, error: {
        code: 'INTERNAL', message: 'Result unknown. Check the door; then reopen Garage.',
        outcome_unknown: req && req.method === 'GARAGE_COMMAND',
      } })
    })
  },
}))
