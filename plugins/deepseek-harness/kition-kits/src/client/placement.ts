/** Where the live window goes. */

/**
 * The live window's widest, CSS pixels: under the editor page's narrow width (480, gateway-page
 * `NARROW`), where the page opens the kit's editor in its Focus display mode, the document without
 * the ribbon, side panes and status bar. The window is for watching; its Open in editor button
 * opens the full editor in the sidebar.
 */
export const LIVE_WIDTH = 440
/** The smallest live window the document still reads in, CSS pixels. */
const LIVE_MIN = { width: 320, height: 240 }
/** The window's top: under DeepSeek Harness's title bar. */
const TOP = 96
const MARGIN = 16

/**
 * Where the live window goes: a small floating window at the top right, beside the conversation's
 * column where there is room (the composer marks its right edge), else over the column's right
 * side; the conversation keeps its width (the sidebar does not open). Null when the window is too
 * small for one, and the file goes in the right sidebar instead.
 */
export function liveWindowRect(viewport: { width: number; height: number }, conversation: { right: number } | null) {
  const beside = viewport.width - (conversation?.right ?? viewport.width) - 2 * MARGIN
  const width = Math.min(LIVE_WIDTH, beside >= LIVE_MIN.width ? beside : viewport.width - 2 * MARGIN)
  const height = Math.min(Math.round(width * 0.8), viewport.height - TOP - MARGIN)
  if (width < LIVE_MIN.width || height < LIVE_MIN.height) return null
  return { x: Math.round(viewport.width - MARGIN - width), y: TOP, width: Math.round(width), height }
}
