/** Screen and print use the same tile, laid out in CSS pixels. */
export function watermarkTile(text: string) {
  const lines = text.match(/[\s\S]{1,16}/gu) ?? [text]
  return { lines, width: 320, height: Math.max(132, lines.length * 20 + 100), angle: -24, fontSize: 15, lineHeight: 18 }
}
