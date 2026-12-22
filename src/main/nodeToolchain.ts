import { existsSync, promises as fsPromises } from 'fs'
import { delimiter, join } from 'path'
import { spawn } from 'child_process'
import { downloadVerified } from './cudaInstaller'
import { run, type RunHooks } from './runLogged'

// Node.js for building XLM Studio's own updates when the machine has none, or one too
// old for the build tools (vite needs 20.19 or 22.12). The official LTS build is
// downloaded into the app's own folder, checked against nodejs.org's checksums and
// unpacked there: no installer, no administrator rights, nothing changed system-wide.

export const NODE_DIST = 'https://nodejs.org/dist'
const MIN_MAJOR_LTS = 22

// "v22.12.1" or "22.12.1" meets what vite 7 needs.
export function nodeVersionOk(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(version.trim())
  if (!m) return false
  const major = +m[1], minor = +m[2]
  return major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19)
}

export interface NodeIndexEntry { version: string; lts: string | false; files: string[] }

// The dist file key and archive of a platform: win-x64-zip, linux-x64, osx-arm64-tar.
function fileKey(platform: string, arch: string): { key: string; ext: string; os: string } | null {
  const a = arch === 'x64' || arch === 'arm64' ? arch : null
  if (!a) return null
  if (platform === 'win32') return { key: `win-${a}-zip`, ext: 'zip', os: 'win' }
  if (platform === 'darwin') return { key: `osx-${a}-tar`, ext: 'tar.gz', os: 'darwin' }
  if (platform === 'linux') return { key: `linux-${a}`, ext: 'tar.xz', os: 'linux' }
  return null
}

// The newest LTS release (at least major 22) that has a build for this system.
export function pickNodeRelease(index: NodeIndexEntry[], platform: string, arch: string): { version: string; archive: string; ext: string } | null {
  const f = fileKey(platform, arch)
  if (!f) return null
  const ok = index
    .filter(e => e.lts && e.files.includes(f.key) && +e.version.replace(/^v/, '').split('.')[0] >= MIN_MAJOR_LTS)
    .sort((x, y) => {
      const px = x.version.replace(/^v/, '').split('.').map(Number), py = y.version.replace(/^v/, '').split('.').map(Number)
      return py[0] - px[0] || py[1] - px[1] || py[2] - px[2]
    })[0]
  if (!ok) return null
  return { version: ok.version, archive: `node-${ok.version}-${f.os}-${arch}.${f.ext}`, ext: f.ext }
}

// The checksum of a file in SHASUMS256.txt ("<hex>  <name>").
export function parseShasums(text: string, name: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim())
    if (m && m[2] === name) return m[1].toLowerCase()
  }
  return null
}

// Where node and npm are inside an unpacked release folder.
export function nodeBinDir(folder: string, platform: string = process.platform): string {
  return platform === 'win32' ? folder : join(folder, 'bin')
}

// PATH with the folders in front, in the spelling the system uses.
export function withPathFront(folders: string[], current: string | undefined = process.env.PATH ?? process.env.Path): string {
  return [...folders, ...(current ? [current] : [])].join(delimiter)
}

function versionOf(cmd: string, env?: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise(resolve => {
    try {
      const p = spawn(cmd, ['--version'], { env: env ?? process.env, windowsHide: true, shell: process.platform === 'win32' && cmd === 'npm' })
      let out = ''
      p.stdout.on('data', d => { out += d })
      p.on('error', () => resolve(null))
      p.on('close', code => resolve(code === 0 ? out.trim() : null))
      setTimeout(() => { try { p.kill() } catch { /* done */ } }, 15000)
    } catch { resolve(null) }
  })
}

// The Node on PATH when it is new enough and comes with npm.
export async function systemNodeOk(): Promise<boolean> {
  const node = await versionOf('node')
  return !!node && nodeVersionOk(node) && !!(await versionOf('npm'))
}

export type NodeToolchain = { ok: true; pathFront: string[]; version: string | null } | { ok: false; error: string }

// A Node to build with: the system's, else the one downloaded into `baseDir`.
export async function ensureNode(baseDir: string, hooks: RunHooks, deps: { fetchText?: (url: string) => Promise<string> } = {}): Promise<NodeToolchain> {
  if (await systemNodeOk()) return { ok: true, pathFront: [], version: null }
  const fetchText = deps.fetchText ?? (async (url: string) => {
    const r = await fetch(url)
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`)
    return r.text()
  })
  try {
    hooks.log('Node.js was not found, or is too old to build with. Downloading the LTS release for the build ...', true)
    const index = JSON.parse(await fetchText(`${NODE_DIST}/index.json`)) as NodeIndexEntry[]
    const rel = pickNodeRelease(index, process.platform, process.arch)
    if (!rel) return { ok: false, error: `No Node.js LTS download exists for ${process.platform} ${process.arch}. Install Node.js 22 yourself.` }
    const folder = join(baseDir, 'node', rel.archive.replace(/\.(zip|tar\.gz|tar\.xz)$/, ''))
    if (!existsSync(join(nodeBinDir(folder), process.platform === 'win32' ? 'node.exe' : 'node'))) {
      const sums = await fetchText(`${NODE_DIST}/${rel.version}/SHASUMS256.txt`)
      const sha = parseShasums(sums, rel.archive)
      if (!sha) return { ok: false, error: `nodejs.org has no checksum for ${rel.archive}.` }
      await fsPromises.mkdir(join(baseDir, 'node'), { recursive: true })
      const archive = join(baseDir, 'node', rel.archive)
      await downloadVerified(`${NODE_DIST}/${rel.version}/${rel.archive}`, archive, sha, hooks)
      hooks.log(`Unpacking Node.js ${rel.version} ...`, true)
      await fsPromises.rm(folder, { recursive: true, force: true })
      // tar unpacks zip files too on Windows 10 and later.
      const code = await run('tar', ['-xf', archive, '-C', join(baseDir, 'node')], hooks, {})
      if (code !== 0) return { ok: false, error: `Unpacking Node.js failed (tar exit code ${code}).` }
      await fsPromises.rm(archive, { force: true })
    }
    const front = [nodeBinDir(folder)]
    const env = { ...process.env, PATH: withPathFront(front) }
    const node = await versionOf('node', env)
    if (!node || !nodeVersionOk(node)) return { ok: false, error: 'The downloaded Node.js does not run on this system.' }
    return { ok: true, pathFront: front, version: node }
  } catch (err) {
    return { ok: false, error: `Could not get Node.js: ${(err as Error).message}` }
  }
}
