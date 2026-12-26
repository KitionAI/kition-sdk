/**
 * The page of `picture.mjs`: a canvas over an opaque picture (`RasterViewport`), painted on as a
 * brush does. `window.strokes(count)` makes that many strokes, scrolling and zooming between them,
 * and answers after how many the canvas no longer showed the picture around the stroke.
 */
import { RasterViewport } from '../src/engine/rasterViewport.ts'

const WIDTH = 2400
const HEIGHT = 1600
/** Opaque all over, and never the backdrop's colour. */
const pixels = async (width: number, height: number) => {
  const rgba = new Uint8Array(width * height * 4)
  new Uint32Array(rgba.buffer).fill(0xff3070a0)
  // An engine in a worker answers later, after the page has drawn.
  await new Promise((done) => setTimeout(done, 1))
  return rgba
}
const doc = {
  width: WIDTH,
  height: HEIGHT,
  render: (_x: number, _y: number, _scale: number, width: number, height: number) => pixels(width, height),
  renderArea: (_x0: number, _y0: number, _x1: number, _y1: number, width: number, height: number) => pixels(width, height),
}
const surface = document.getElementById('surface') as HTMLCanvasElement
const viewport = new RasterViewport(surface, doc, '#00ff00', () => undefined, false)
const frame = () => new Promise((done) => requestAnimationFrame(done))

/** Where the canvas shows the backdrop though the picture lies there: a small copy is read, so the canvas itself never is. */
const probe = document.createElement('canvas')
probe.width = 60
probe.height = 40
const copy = probe.getContext('2d', { willReadFrequently: true })!
function lost() {
  copy.clearRect(0, 0, probe.width, probe.height)
  copy.drawImage(surface, 0, 0, probe.width, probe.height)
  const { data } = copy.getImageData(0, 0, probe.width, probe.height)
  let gone = 0
  for (let y = 0; y < probe.height; y += 1) {
    for (let x = 0; x < probe.width; x += 1) {
      const at = viewport.toImage(((x + 0.5) / probe.width) * 1200, ((y + 0.5) / probe.height) * 800)
      const inside = at.x > 40 && at.y > 40 && at.x < WIDTH - 40 && at.y < HEIGHT - 40
      if (inside && data[(y * probe.width + x) * 4 + 1] > 200) gone += 1
    }
  }
  return gone
}

async function strokes(count: number) {
  viewport.fit()
  await viewport.render()
  let losses = 0
  let drawn = 0
  let took = 0
  for (let stroke = 0; stroke < count; stroke += 1) {
    const zoom = [0.4, 1, 0.75, 2][stroke % 4]
    viewport.zoomTo(zoom)
    await viewport.render()
    for (let step = 0; step < 12; step += 1) {
      const x = 300 + ((stroke * 97) % 1500) + step * 20
      const y = 300 + ((stroke * 61) % 900)
      await viewport.patch({ x0: x, y0: y, x1: x + 60, y1: y + 60 })
      await frame()
    }
    if (lost() > 0) {
      losses += 1
      await viewport.render()
    }
    // A drag of the picture: how long each frame's draw takes.
    for (let step = 0; step < 6; step += 1) {
      const started = performance.now()
      viewport.panBy(9, 5)
      took += performance.now() - started
      drawn += 1
      await frame()
    }
  }
  return { losses, drawMs: took / drawn }
}

declare global {
  interface Window {
    strokes: typeof strokes
  }
}
window.strokes = strokes
