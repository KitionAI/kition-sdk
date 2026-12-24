/**
 * A `ts-worker` engine module for the lent fonts' tests (engine contract E9b): its documents use
 * the font family their text names (and "Late Serif" once a command ran), a command needs the one
 * its `fontFamily` names, and the document class records the families the host can lend, each
 * `addFonts` call, and how many of those had come when each command ran.
 */
import { NotesDocument } from './notes_engine.js'

export const lent = { families: [], added: [], atCommand: [] }

export default async function prepare() {}

export class FontedDocument extends NotesDocument {
  static open(_name, bytes) {
    return new FontedDocument(new TextDecoder().decode(bytes))
  }

  static addFonts(bytes, lengths, faces) {
    lent.added.push({ bytes: [...bytes], lengths: [...lengths], faces: [...faces] })
    return lengths.length
  }

  static setFontFamilies(families) {
    lent.families.push(JSON.parse(families))
  }

  fontFamilies() {
    return JSON.stringify([{ fontFamily: this.title }, ...(this.late ? [{ fontFamily: 'Late Serif' }] : [])])
  }

  commandFonts(_command, params) {
    const { fontFamily } = JSON.parse(params)
    return JSON.stringify(fontFamily ? [{ fontFamily }] : [])
  }

  execute() {
    lent.atCommand.push(lent.added.length)
    this.late = true
    return 'null'
  }
}
