import { align, createWidget, prop, setStatusBarVisible, widget } from '@zos/ui'
import { BasePage } from '@zeppos/zml/base-page'
import { setTimeout as setWatchTimeout, clearTimeout as clearWatchTimeout } from '@zos/timer'
import { GarageController } from '../lib/controller.js'

import { lighting, watchScene } from '../lib/scene.js'

const muted = 0x82878b
const dot = { x: 340, y: 231, w: 18, h: 18, radius: 9 }

function button(y, key, onTap) {
  const skin = 'controls/rocker-' + key
  return createWidget(widget.BUTTON, {
    x: 180, y, w: 120, h: 86,
    text: '',
    normal_src: skin + '.png',
    press_src: skin + '-pressed.png',
    click_func: onTap,
  })
}

function indicator(state, ready) {
  if (state.connectionError || state.uncertain || state.commandRejected) return 0xf36f64
  if (state.stopBusy || state.movementBusy || !state.remote) return 0xeab665
  if (!ready) return 0xf36f64
  return state.remote.mode === 'mock' ? 0x7daaff : 0x57ff9d
}

Page(BasePage({
  onInit() {
    this.controller = new GarageController({
      request: (payload, options) => this.request(payload, options),
      onChange: (state) => this.renderState(state),
    })
  },
  build() {
    setStatusBarVisible(false)
    createWidget(widget.FILL_RECT, { x: 0, y: 0, w: 480, h: 480, color: 0x000000 })
    this.background = createWidget(widget.IMG, { x: 0, y: 0, w: 480, h: 480, src: 'scene/unknown.png' })
    this.slats = Array.from({ length: 19 }, (_, n) => createWidget(widget.IMG, {
      x: 0, y: Math.floor(n * 480 / 19), src: 'scene/slat-day.png',
    }))
    this.reportBadge = createWidget(widget.FILL_RECT, { x: 105, y: 43, w: 270, h: 32, radius: 16, color: 0x182629 })
    this.reportLabel = createWidget(widget.TEXT, {
      x: 105, y: 43, w: 270, h: 32, text: 'Last report', color: 0xffffff, text_size: 20,
      align_h: align.CENTER_H, align_v: align.CENTER_V,
    })
    createWidget(widget.FILL_RECT, { x: 173, y: 94, w: 134, h: 292, radius: 67, color: 0x788685 })
    createWidget(widget.FILL_RECT, { x: 174, y: 95, w: 132, h: 290, radius: 66, color: 0x151e20 })
    button(101, 'up', () => this.controller.move('open'))
    button(197, 'stop', () => this.controller.stop())
    button(293, 'down', () => this.controller.move('close'))
    createWidget(widget.FILL_RECT, { x: 333, y: 224, w: 32, h: 32, radius: 16, color: 0x9ba5a9 })
    createWidget(widget.FILL_RECT, { x: 335, y: 226, w: 28, h: 28, radius: 14, color: 0x141b20 })
    this.indicator = createWidget(widget.FILL_RECT, { ...dot, color: muted })
    this.renderState(this.controller.state)
    this.nextRead = 0
    this.tickScene()
  },
  tickScene() {
    this.updateScene(this.controller.state)
    const state = this.controller.state
    if (Date.now() >= this.nextRead && !state.refreshBusy && !state.stopBusy && !state.movementBusy && !state.uncertain) {
      this.nextRead = Date.now() + (state.travel ? 2500 : 30000)
      this.controller.refresh()
    }
    this.sceneTimer = setWatchTimeout(() => this.tickScene(), state.travel ? 100 : 500)
  },
  updateScene(state) {
    const now = new Date()
    const light = lighting(now.getHours())
    const { slats: count, label } = watchScene(state, now.getTime(), this.controller.lastCommandAt)
    if (this.lastLight === light && this.lastCount === count && this.lastLabel === label) return
    this.lastLabel = label
    this.reportLabel.setProperty(prop.TEXT, label)
    this.reportLabel.setProperty(prop.VISIBLE, !!label)
    this.reportBadge.setProperty(prop.VISIBLE, !!label)
    const background = count === null ? 'unknown' : light
    if (background !== this.lastBackground) {
      this.background.setProperty(prop.SRC, 'scene/' + background + '.png')
      this.lastBackground = background
    }
    if (light !== this.lastLight) {
      for (const slat of this.slats) slat.setProperty(prop.SRC, 'scene/slat-' + light + '.png')
    }
    const rows = Math.ceil(count || 0)
    const shift = Math.round((rows - (count || 0)) * 480 / 19)
    this.slats.forEach((slat, n) => {
      if (n < rows) slat.setProperty(prop.Y, Math.floor(n * 480 / 19) - shift)
      if (this.lastCount === undefined || (n < Math.ceil(this.lastCount || 0)) !== (n < rows)) {
        slat.setProperty(prop.VISIBLE, n < rows)
      }
    })
    this.lastCount = count
    this.lastLight = light
  },
  renderState(state) {
    if (!this.indicator) return
    if (state.travel && !this.wasTravelling) this.nextRead = 0
    this.wasTravelling = !!state.travel
    this.updateScene(state)
    const ready = this.controller.canMove()
    this.indicator.setProperty(prop.MORE, { ...dot, color: indicator(state, ready) })
  },
  onDestroy() {
    if (this.sceneTimer !== undefined) clearWatchTimeout(this.sceneTimer)
    if (this.controller) this.controller.destroy()
  },
}))
