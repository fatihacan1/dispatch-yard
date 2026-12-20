// Builds Yard for this computer's system and puts it into the branch "bin", where "npm install" gets it. Run it after a change is pushed:
//   npm run publish-program
// The branch is always one commit, so old programs do not pile up. Programs of other systems stay as they are.
import { createHash } from 'crypto'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { gzipSync } from 'zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), win = process.platform === 'win32', system = `${process.platform}-${process.arch}`
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
if (git(root, 'status', '--porcelain')) throw new Error('Commit your changes first: the program must match the source.')
git(root, 'fetch', '-q', 'origin')
const commit = git(root, 'rev-parse', 'HEAD')
if (commit !== git(root, 'rev-parse', 'origin/main')) throw new Error('Push main first: the program must match the source.')

// Names of folders on this computer do not belong in a public program. crt-static: Windows without the Visual C++ runtime.
const flags = [`--remap-path-prefix=${homedir()}=/home`, `--remap-path-prefix=${root.replace(/[\\/]$/, '')}=/yard`, ...(win ? ['-Ctarget-feature=+crt-static'] : [])]
const target = join(root, 'target', 'publish')
execFileSync('cargo', ['build', '--release', '--locked', '--target-dir', target], { cwd: root, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') } })
const program = readFileSync(join(target, 'release', win ? 'yard.exe' : 'yard'))
const sha256 = createHash('sha256').update(program).digest('hex'), file = `yard-${system}-${sha256.slice(0, 12)}.gz`

const dir = mkdtempSync(join(tmpdir(), 'yard-bin-')), url = git(root, 'remote', 'get-url', 'origin')
try {
  let programs = {}
  if (git(root, 'ls-remote', 'origin', 'refs/heads/bin')) {
    git(dir, 'clone', '-q', '--depth', '1', '--branch', 'bin', url, '.')
    programs = JSON.parse(readFileSync(join(dir, 'programs.json'), 'utf8')).programs
    if (programs[system]) rmSync(join(dir, programs[system].file), { force: true })
  } else git(dir, 'init', '-q')
  programs[system] = { file, sha256, commit }
  writeFileSync(join(dir, file), gzipSync(program, { level: 9 }))
  writeFileSync(join(dir, 'programs.json'), JSON.stringify({ programs }, null, 2) + '\n')
  writeFileSync(join(dir, '.gitattributes'), '*.gz binary\n')
  git(dir, 'checkout', '-q', '--orphan', 'new')
  git(dir, 'add', '-A')
  for (const k of ['user.name', 'user.email']) git(dir, 'config', k, git(root, 'log', '-1', k === 'user.name' ? '--format=%an' : '--format=%ae'))
  git(dir, 'commit', '-qm', `Programs built from ${commit.slice(0, 7)}`)
  git(dir, 'push', '-qf', url, 'new:bin')
  console.log(`${file} is in the branch "bin".`)
} finally { rmSync(dir, { recursive: true, force: true }) }
