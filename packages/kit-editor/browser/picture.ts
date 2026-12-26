/**
 * The page of `picture.mjs`: a canvas over an opaque picture (`RasterViewport`), painted on as a
 * brush does, with the brush's outline drawn over it. `window.painter.press(index)` begins a stroke
 * and `release()` ends it, answering whether the canvas stopped showing the picture around it.
 */
import { RasterViewport } from '../src/engine/rasterViewport.ts'

const WIDTH = 1600
const HEIGHT = 1000
/** Opaque all over, and darker than the checks that show where nothing is painted. */
const pixels = async (width: number, height: number) => {
  const rgba = new Uint8Array(width * height * 4)
  new Uint32Array(rgba.buffer).fill(0xff3070a0)
  // An engine in a worker answers later, after the page has drawn.
  await new Promise((done) => setTimeout(done, 2))
  return rgba
}
const doc = {
  width: WIDTH,
  height: HEIGHT,
  render: (_x: number, _y: number, _scale: number, width: number, height: number) => pixels(width, height),
  renderArea: (_x0: number, _y0: number, _x1: number, _y1: number, width: number, height: number) => pixels(width, height),
}
const surface = document.getElementById('surface') as HTMLCanvasElement
const viewport = new RasterViewport(surface, doc, '#f4f4f6', () => undefined)
const frame = () => new Promise((done) => requestAnimationFrame(done))
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

const brush = { x: 0, y: 0 }
viewport.decorate = (context, toScreen, view) => {
  const at = toScreen(brush.x, brush.y)
  context.beginPath()
  context.arc(at.x, at.y, 30 * view.zoom, 0, 2 * Math.PI)
  context.stroke()
}

/** Whether the canvas shows light checks where the picture lies: a small copy is read, so the canvas itself never is. */
const probe = document.createElement('canvas')
probe.width = 60
probe.height = 40
const copy = probe.getContext('2d', { willReadFrequently: true })!
function lost() {
  copy.clearRect(0, 0, probe.width, probe.height)
  copy.drawImage(surface, 0, 0, probe.width, probe.height)
  const { data } = copy.getImageData(0, 0, probe.width, probe.height)
  for (let y = 0; y < probe.height; y += 1) {
    for (let x = 0; x < probe.width; x += 1) {
      const at = viewport.toImage(((x + 0.5) / probe.width) * surface.clientWidth, ((y + 0.5) / probe.height) * surface.clientHeight)
      const inside = at.x > 40 && at.y > 40 && at.x < WIDTH - 40 && at.y < HEIGHT - 40
      if (inside && data[(y * probe.width + x) * 4 + 1] > 200) return true
    }
  }
  return false
}

async function dabs(count: number) {
  for (let dab = 0; dab < count; dab += 1) {
    brush.x += 20
    await viewport.patch({ x0: brush.x - 30, y0: brush.y - 30, x1: brush.x + 30, y1: brush.y + 30 })
    await frame()
  }
}

const painter = {
  /** The button goes down and the brush moves, then rests. */
  async press(index: number) {
    // The whole picture for most strokes; closer now and then, where the view shows a part of it.
    if (index % 5 === 0) {
      if (index % 10 === 0) viewport.fit()
      else viewport.zoomTo(2)
      await viewport.render()
    }
    brush.x = 200 + ((index * 97) % 900)
    brush.y = 200 + ((index * 61) % 600)
    await dabs(6)
    await pause(150)
  },
  /** The brush moves on and the button goes up; the canvas is left alone for a moment, as between two strokes. */
  async release() {
    const early = lost()
    await dabs(6)
    await pause(300)
    const late = lost()
    // Whole again, so each loss counts once.
    if (early || late) await viewport.render()
    return early || late
  },
}

declare global {
  interface Window {
    painter: typeof painter
  }
}
viewport.fit()
await viewport.render()
window.painter = painter
