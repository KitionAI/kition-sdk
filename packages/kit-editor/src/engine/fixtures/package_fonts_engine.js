/**
 * A `ts-worker` engine module for the package fonts' tests (engine contract E9c): a document needs
 * `Latin.ttf`, and `Song.ttf` or, once that cannot be read, `Both.ttf` when its text has Chinese.
 * `fonts` records the files it was given with their first byte, and `laidOutWith` how many it had
 * each time its size was asked for (when it is laid out). An `.svg` measures its text while it is
 * read, and `atOpen` is how many files the engine had then. A command with `measured` stores the
 * width of its text. `came` is how many files the engine had each time it heard that some came.
 */
import { NotesDocument } from './notes_engine.js'

export const fonts = { given: [], laidOutWith: [], came: [] }

export default async function prepare() {}

const has = (file) => fonts.given.some(([name, byte]) => name === file && byte !== undefined)
const settled = (file) => fonts.given.some(([name]) => name === file)

export class PackagedDocument extends NotesDocument {
  static packageFontsToOpen(name, bytes) {
    const wants = name.endsWith('.svg') && /\p{Script=Han}/u.test(new TextDecoder().decode(bytes)) && !settled('Song.ttf')
    return JSON.stringify(wants ? ['Song.ttf'] : [])
  }

  static open(_name, bytes) {
    fonts.atOpen = fonts.given.length
    return new PackagedDocument(new TextDecoder().decode(bytes))
  }

  static addPackageFont(file, bytes) {
    fonts.given.push([file, bytes[0]])
    return bytes.length ? 1 : 0
  }

  get width() {
    fonts.laidOutWith.push(fonts.given.length)
    return 1
  }

  set width(_width) {}

  packageFonts() {
    const files = ['Latin.ttf']
    if (/\p{Script=Han}/u.test(this.title + (this.written ?? ''))) files.push(...(settled('Song.ttf') && !has('Song.ttf') ? ['Song.ttf', 'Both.ttf'] : ['Song.ttf']))
    return JSON.stringify(files.filter((file) => !settled(file)))
  }

  fontsCame() {
    fonts.came.push(fonts.given.length)
  }

  commandFonts(_command, params) {
    const { text, measured } = JSON.parse(params)
    this.written = text
    return JSON.stringify(measured && !has('Song.ttf') ? [{ fontFamily: 'Song' }] : [])
  }

  execute(_command, params) {
    fonts.atCommand = fonts.given.length
    this.title += JSON.parse(params).text ?? ''
    return 'null'
  }
}
