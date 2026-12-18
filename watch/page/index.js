import { align, createWidget, prop, setStatusBarVisible, widget } from '@zos/ui'
import { BasePage } from '@zeppos/zml/base-page'
import { setTimeout as setWatchTimeout, clearTimeout as clearWatchTimeout } from '@zos/timer'
import { GarageController } from '../lib/controller.js'

import { feedback, lighting, watchScene } from '../lib/scene.js'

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
    const panel = (x, y, w, h) => createWidget(widget.FILL_RECT, { x, y, w, h, radius: 12, color: 0x132024 })
    const line = (x, y, w, h, size, color, background = true) => {
      if (background) panel(x, y, w, h)
      return createWidget(widget.TEXT, {
        x, y, w, h, text: '', color, text_size: size,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
      })
    }
    this.lines = {
      report: createWidget(widget.BUTTON, {
        x: 122, y: 33, w: 236, h: 36, radius: 18, text: '', text_size: 21,
        color: 0xffffff, normal_color: 0x182629, press_color: 0x385459,
        click_func: () => this.controller.resume(),
      }),
      before: line(113, 69, 254, 24, 17, 0xb8d3d8),
      message: line(85, 388, 310, 28, 17, 0xffffff),
      ages: line(119, 416, 242, 24, 16, 0xb8d3d8),
    }
    this.estimateBackground = panel(28, 225, 125, 30)
    this.estimate = line(28, 225, 125, 30, 18, 0xffce81, false)
    this.estimate.setProperty(prop.TEXT, 'Estimated')
    this.lastText = {}
    createWidget(widget.FILL_RECT, { x: 173, y: 94, w: 134, h: 292, radius: 67, color: 0x788685 })
    createWidget(widget.FILL_RECT, { x: 174, y: 95, w: 132, h: 290, radius: 66, color: 0x151e20 })
    button(101, 'up', () => this.controller.move('open'))
    button(197, 'stop', () => this.controller.stop())
    button(293, 'down', () => this.controller.move('close'))
    createWidget(widget.FILL_RECT, { x: 333, y: 224, w: 32, h: 32, radius: 16, color: 0x9ba5a9 })
    createWidget(widget.FILL_RECT, { x: 335, y: 226, w: 28, h: 28, radius: 14, color: 0x141b20 })
    this.indicator = createWidget(widget.FILL_RECT, { ...dot, color: muted })
    this.renderState(this.controller.state)
    this.tickScene()
  },
  tickScene() {
    this.updateScene(this.controller.state)
    const state = this.controller.state
    this.controller.tick()
    this.sceneTimer = setWatchTimeout(() => this.tickScene(), state.travel ? 100 : 500)
  },
  updateScene(state) {
    const now = new Date()
    const light = lighting(now.getHours())
    const { slats: count, label } = watchScene(state, now.getTime(), this.controller.lastCommandAt)
    const lines = feedback(state, now.getTime(), now.getTime() >= this.controller.activeUntil, label)
    for (const key of Object.keys(lines)) {
      if (lines[key] !== this.lastText[key]) this.lines[key].setProperty(prop.TEXT, lines[key])
    }
    this.lastText = lines
    if (this.wasTravelling !== !!state.travel) {
      this.wasTravelling = !!state.travel
      this.estimateBackground.setProperty(prop.VISIBLE, this.wasTravelling)
      this.estimate.setProperty(prop.VISIBLE, this.wasTravelling)
    }
    if (this.lastLight === light && this.lastCount === count) return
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
    this.updateScene(state)
    const ready = this.controller.canMove()
    this.indicator.setProperty(prop.MORE, { ...dot, color: indicator(state, ready) })
  },
  onDestroy() {
    if (this.sceneTimer !== undefined) clearWatchTimeout(this.sceneTimer)
    if (this.controller) this.controller.destroy()
  },
}))
