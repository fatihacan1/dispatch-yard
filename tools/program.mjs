// Gets the built program, so nobody needs Rust. tools/publish.mjs puts it into the branch "bin".
//   node tools/program.mjs get      download it, or a newer one (npm install)
//   node tools/program.mjs start    run it (npm run yard)
// In a folder where Yard was built from source (target/), that is what runs.
import { createHash } from 'crypto'
import { spawn, spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { gunzipSync } from 'zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = process.env.YARD_BIN || 'https://raw.githubusercontent.com/fatihacan1/dispatch-yard/bin'
const system = `${process.platform}-${process.arch}`
const file = join(root, 'bin', process.platform === 'win32' ? 'yard.exe' : 'yard')
const built = () => existsSync(join(root, 'target', 'release'))
const hash = (b) => createHash('sha256').update(b).digest('hex')

async function load(name) {
  const r = await fetch(`${from}/${name}`, { signal: AbortSignal.timeout(120000) })
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

async function get() {
  const { programs } = JSON.parse(await load('programs.json'))
  // Windows on ARM runs the x64 program.
  const p = programs[system] || (system === 'win32-arm64' && programs['win32-x64'])
  if (!p) {
    console.log(`There is no built program for ${system} yet, so it is built here. This takes a few minutes.`)
    if (spawnSync('cargo', ['build', '--release', '--locked'], { cwd: root, stdio: 'inherit' }).status === 0) return
    throw new Error(`on ${system} it needs Rust 1.95 or newer: install it from https://rustup.rs and try again`)
  }
  if (existsSync(file) && hash(readFileSync(file)) === p.sha256) return console.log('Yard is up to date.')
  console.log('Downloading Yard...')
  const program = gunzipSync(await load(p.file))
  if (hash(program) !== p.sha256) throw new Error('the download is damaged, try again')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file + '.new', program)
  chmodSync(file + '.new', 0o755)
  // Windows does not overwrite a program that runs, but it lets it be renamed.
  const old = `${file}.${Date.now()}.old`
  if (existsSync(file)) renameSync(file, old)
  renameSync(file + '.new', file)
  try { rmSync(old, { force: true }) } catch { /* still running; .gitignore covers it */ }
}

function start() {
  const [command, args] = built() ? ['cargo', ['run', '--release', '--quiet']] : [file, []]
  const p = spawn(command, args, { cwd: root, stdio: 'inherit', windowsHide: true })
  p.on('error', (e) => { console.error(`Yard did not start: ${e.message}`); process.exit(1) })
  p.on('exit', (code) => process.exit(code ?? 1))
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => p.kill(s))
}

try {
  if (process.argv[2] === 'start') { if (!built() && !existsSync(file)) await get(); start() }
  else if (built()) console.log('Yard was built from source here, nothing to download.')
  else await get()
} catch (e) {
  console.error(`Yard could not be installed: ${e.message}`)
  process.exit(1)
}
