#!/usr/bin/env node
// FFmpeg for the tests of crates/media that compare with it, built from its own release:
//
//   node tools/media-ffmpeg.mjs <folder> [--archive <file>]
//
// <folder> gets bin/ffmpeg and bin/ffprobe. The source is downloaded from ffmpeg.org, or read from
// --archive, and is not unpacked unless it is the release named here, byte for byte. To take another
// one, check the signature of its archive (the .asc beside it, by the FFmpeg release signing key,
// FCF9 86EA 15E6 E293 A564 4F10 B432 2F04 D676 58D8) and write its version and SHA-256 below.
//
// It needs a C compiler, make, nasm, pkg-config and the development files of the libraries it is
// configured with. CI runs it in the job media-oracles (.github/workflows/ci.yml). Exits 0, or 1 with
// what went wrong.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const VERSION = '9.0.1'
const SHA256 = 'cf38e0e28c7e5605942c4a77755349b0145804a397af37eb1fb4c77cb237f635'
const SOURCE = `https://ffmpeg.org/releases/ffmpeg-${VERSION}.tar.xz`
/** What the tests have FFmpeg encode and decode beside its own codecs; the version in Ubuntu 24.04 does. */
const LIBRARIES = ['libx264', 'libx265', 'libvpx', 'libsvtav1', 'libdav1d', 'libopus', 'libmp3lame', 'libwebp', 'zlib']

function fail(message) {
  console.error(`media-ffmpeg: ${message}`)
  process.exit(1)
}

const [folder, option, given, ...more] = process.argv.slice(2)
if (!folder || folder.startsWith('--') || more.length || (option !== undefined && (option !== '--archive' || !given))) {
  fail('usage: media-ffmpeg.mjs <folder> [--archive <file>]')
}

async function download() {
  const answer = await fetch(SOURCE)
  if (!answer.ok) fail(`${SOURCE}: ${answer.status} ${answer.statusText}`)
  return Buffer.from(await answer.arrayBuffer())
}

const archive = given ? fs.readFileSync(given) : await download()
const hash = createHash('sha256').update(archive).digest('hex')
if (hash !== SHA256) fail(`${given ?? SOURCE} is not FFmpeg ${VERSION}: its SHA-256 is ${hash}, not ${SHA256}`)

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'media-ffmpeg-'))
try {
  const packed = path.join(work, 'ffmpeg.tar.xz')
  fs.writeFileSync(packed, archive)
  execFileSync('tar', ['-xJf', packed, '-C', work])
  const run = (command, ...args) => execFileSync(command, args, { cwd: path.join(work, `ffmpeg-${VERSION}`), stdio: ['ignore', 'inherit', 'inherit'] })
  const quiet = ['--disable-doc', '--disable-debug', '--disable-ffplay', '--disable-autodetect']
  run('./configure', `--prefix=${path.resolve(folder)}`, ...quiet, '--enable-gpl', ...LIBRARIES.map((name) => `--enable-${name}`))
  run('make', `-j${os.availableParallelism()}`, 'V=0')
  run('make', 'install-progs')
} catch (error) {
  fail(`FFmpeg ${VERSION} was not built: ${error.message}`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
