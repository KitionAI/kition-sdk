/**
 * A `ts-worker` engine module for the tests of the files a kit brings (engine contract E9c): a document
 * needs `fonts/Latin.ttf`, and `fonts/Song.ttf` when its text has Chinese; one with `piano` in its text also plays `instruments/piano.opus`, which nothing it
 * draws depends on. `files` records those it was given with their first byte, and `laidOutWith` how many
 * it had each time its size was asked for (when it is laid out). An `.svg` measures its text while it is
 * read, and `atOpen` is how many files the engine had then. A command with `measured` stores the
 * width of its text. `came` is how many files the engine had each time it heard that some came.
 */
import { NotesDocument } from './notes_engine.js'

export const files = { given: [], laidOutWith: [], came: [] }

export default async function prepare() {}

const has = (file) => files.given.some(([name, byte]) => name === file && byte !== undefined)
const settled = (file) => files.given.some(([name]) => name === file)

export class PackagedDocument extends NotesDocument {
  static packageResourcesToOpen(name, bytes) {
    const wants = name.endsWith('.svg') && /\p{Script=Han}/u.test(new TextDecoder().decode(bytes)) && !settled('fonts/Song.ttf')
    return JSON.stringify(wants ? ['fonts/Song.ttf'] : [])
  }

  static open(_name, bytes) {
    files.atOpen = files.given.length
    return new PackagedDocument(new TextDecoder().decode(bytes))
  }

  static addPackageResource(path, bytes) {
    files.given.push([path, bytes[0]])
    return bytes.length > 0
  }

  get width() {
    files.laidOutWith.push(files.given.length)
    return 1
  }

  set width(_width) {}

  packageResources() {
    const wants = ['fonts/Latin.ttf']
    if (/\p{Script=Han}/u.test(this.title + (this.written ?? ''))) wants.push('fonts/Song.ttf')
    return JSON.stringify(wants.filter((path) => !settled(path)))
  }

  backgroundResources() {
    return JSON.stringify(/piano/.test(this.title) && !settled('instruments/piano.opus') ? ['instruments/piano.opus'] : [])
  }

  resourcesCame() {
    files.came.push(files.given.length)
  }

  commandFonts(_command, params) {
    const { text, measured } = JSON.parse(params)
    this.written = text
    return JSON.stringify(measured && !has('fonts/Song.ttf') ? [{ fontFamily: 'Song' }] : [])
  }

  history = []

  disabledCommands() {
    return JSON.stringify(this.history.length ? [] : ['edit.undo'])
  }

  execute(command, params) {
    files.atCommand = files.given.length
    if (command === 'edit.undo') {
      this.title = this.history.pop() ?? this.title
      return 'null'
    }
    this.history.push(this.title)
    this.title += JSON.parse(params).text ?? ''
    return 'null'
  }
}
