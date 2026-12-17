/**
 * A `ts-worker` engine module for the lent fonts' tests (engine contract E9b): its documents use
 * the font family their text names (and "Late Serif" once a command ran), and the document class
 * records the families the host can lend and each `addFonts` call.
 */
import { NotesDocument } from './notes_engine.js'

export const lent = { families: [], added: [] }

export default async function prepare() {}

export class FontedDocument extends NotesDocument {
  static open(_name, bytes) {
    return new FontedDocument(new TextDecoder().decode(bytes))
  }

  static addFonts(bytes, lengths, indices) {
    lent.added.push({ bytes: [...bytes], lengths: [...lengths], indices: [...indices] })
    return lengths.length
  }

  static setFontFamilies(families) {
    lent.families.push(JSON.parse(families))
  }

  fontFamilies() {
    return JSON.stringify([{ fontFamily: this.title }, ...(this.late ? [{ fontFamily: 'Late Serif' }] : [])])
  }

  execute() {
    this.late = true
    return 'null'
  }
}
