import { createHash } from 'crypto'
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, promises as fsPromises } from 'fs'
import { basename, join } from 'path'
import { git, readHeadCommit } from './strataEngine'
import { SOURCE_MARKER } from './buildPlatform'
import type { VariantFacts } from '../shared/engineVariants'

// Written into the folder of every engine the app installs itself (a downloaded
// release, a compiled build, a clone), so it can be told from one put into the
// engines folder by hand. Only marked installs are ever removed automatically.
export const INSTALL_MARKER = '.xlm-install.json'

export type InstallVia = 'release' | 'source' | 'clone'

export interface InstallMarker {
  via: InstallVia
  repo?: string
  version: string
  commit?: string | null
  installedAt: number
  // The user took the install out of the tracker's care (Settings > Installed Engines):
  // it is never deleted automatically, and an update installs a new version beside it.
  manual?: boolean
  // An older version that was kept because a Template pinned it when a newer
  // one was installed (Settings > Engines > Installed Engines).
  kept?: boolean
}

export function readInstallMarker(dir: string): InstallMarker | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, INSTALL_MARKER), 'utf8'))
    return raw && typeof raw.version === 'string' && typeof raw.via === 'string' ? raw as InstallMarker : null
  } catch {
    return null
  }
}

// Inside a clone the marker must not count as a change to it: `git status` has to
// stay empty for an untouched install. The clone's own exclude file hides it.
async function excludeFromClone(dir: string): Promise<void> {
  const info = join(dir, '.git', 'info')
  if (!existsSync(join(dir, '.git'))) return
  try {
    await fsPromises.mkdir(info, { recursive: true })
    const file = join(info, 'exclude')
    const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (!current.split(/\r?\n/).includes(INSTALL_MARKER)) await fsPromises.appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}${INSTALL_MARKER}\n`)
  } catch { /* a read-only .git: the install just counts as modified */ }
}

// Keeps what an earlier marker of the same folder said about it being kept.
export async function writeInstallMarker(dir: string, marker: Omit<InstallMarker, 'installedAt'> & { installedAt?: number }): Promise<void> {
  const previous = readInstallMarker(dir)
  const full: InstallMarker = { ...marker, installedAt: marker.installedAt ?? Date.now() }
  if (previous?.kept && marker.kept === undefined) full.kept = true
  await fsPromises.writeFile(join(dir, INSTALL_MARKER), JSON.stringify(full, null, 2))
  await excludeFromClone(dir)
}

// Builds made by versions of the app that predate the install marker carry a
// source marker, which says as much.
export function isAppInstall(dir: string): boolean {
  const marker = readInstallMarker(dir)
  return marker ? !marker.manual : existsSync(join(dir, SOURCE_MARKER))
}

// Hands an install to the tracker's care or takes it out of it. An install the app did not
// make gets a marker of its own describing what is known about it.
export async function setInstallTracking(dir: string, tracked: boolean): Promise<void> {
  const known = readInstallMarker(dir)
  const base: InstallMarker = known ?? {
    via: existsSync(join(dir, SOURCE_MARKER)) ? 'source' : existsSync(join(dir, '.git')) ? 'clone' : 'release',
    version: basename(dir),
    commit: existsSync(join(dir, '.git')) ? readHeadCommit(dir) : null,
    installedAt: Date.now()
  }
  const next: InstallMarker = { ...base }
  if (tracked) delete next.manual
  else { next.manual = true; delete next.kept }
  await fsPromises.writeFile(join(dir, INSTALL_MARKER), JSON.stringify(next, null, 2))
  await excludeFromClone(dir)
}

export async function setInstallKept(dir: string, kept: boolean): Promise<void> {
  const marker = readInstallMarker(dir)
  if (!marker || !!marker.kept === kept) return
  const next: InstallMarker = { ...marker }
  if (kept) next.kept = true
  else delete next.kept
  await fsPromises.writeFile(join(dir, INSTALL_MARKER), JSON.stringify(next, null, 2))
}

export function isKeptInstall(dir: string): boolean {
  return readInstallMarker(dir)?.kept === true
}

const sha1 = (data: string | Buffer): string => createHash('sha1').update(data).digest('hex')

function hashFile(file: string): Promise<string> {
  return new Promise(resolve => {
    const h = createHash('sha1')
    const s = createReadStream(file)
    s.on('data', c => h.update(c))
    s.on('end', () => resolve(h.digest('hex')))
    s.on('error', () => resolve('unreadable'))
  })
}

const factsCache = new Map<string, { key: string; facts: VariantFacts }>()

// A clone's state: its commit, whether `git status --porcelain` prints anything,
// and a fingerprint that also covers the uncommitted changes, so two clones with
// the same edits compare equal.
async function cloneFacts(dir: string): Promise<VariantFacts> {
  const status = await git(['status', '--porcelain'], dir, { timeoutMs: 15000 })
  const commit = readHeadCommit(dir) ?? ''
  if (!status.ok) return { dirty: false, fingerprint: sha1(`clone|${commit}|git-unreadable`) }
  if (status.stdout === '') return { dirty: false, fingerprint: sha1(`clone|${commit}`) }
  const parts = [`clone|${commit}`, status.stdout]
  const diff = await git(['diff', 'HEAD'], dir, { timeoutMs: 30000 })
  parts.push(diff.stdout)
  const untracked = await git(['ls-files', '--others', '--exclude-standard', '-z'], dir, { timeoutMs: 15000 })
  const files = untracked.stdout.split('\0').filter(Boolean).sort().slice(0, 300)
  for (const f of files) {
    try {
      const st = statSync(join(dir, f))
      parts.push(`${f}|${st.size}|${st.size <= 2 * 1024 * 1024 ? await hashFile(join(dir, f)) : st.mtimeMs}`)
    } catch { parts.push(`${f}|gone`) }
  }
  return { dirty: true, fingerprint: sha1(parts.join('\n')) }
}

// A build's files: the executable's content and the names and sizes of what
// sits beside it, a few folders deep.
async function buildFacts(dir: string, exe: string): Promise<VariantFacts> {
  const listing: string[] = []
  const walk = (d: string, depth: number, rel: string): void => {
    let entries: import('fs').Dirent[]
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      if (e.isDirectory()) { if (depth < 2) walk(join(d, e.name), depth + 1, `${rel}${e.name}/`) } else {
        try { listing.push(`${rel}${e.name}|${statSync(join(d, e.name)).size}`) } catch { /* vanished */ }
      }
      if (listing.length > 600) return
    }
  }
  walk(dir, 0, '')
  listing.sort()
  const exeHash = await hashFile(join(dir, exe))
  return { dirty: false, fingerprint: sha1(`build|${exeHash}|${listing.join('\n')}`) }
}

// Facts for one install, cached while its folder is unchanged (the clone's HEAD and
// index, or the executable's size and time).
export async function installFacts(b: { path: string; exe: string; engine?: string }): Promise<VariantFacts> {
  const isClone = existsSync(join(b.path, '.git'))
  let stamp = ''
  try {
    stamp = isClone
      ? `${readHeadCommit(b.path)}|${statSync(join(b.path, '.git', 'index')).mtimeMs}|${Math.floor(Date.now() / 30000)}`
      : `${statSync(join(b.path, b.exe)).size}|${statSync(join(b.path, b.exe)).mtimeMs}`
  } catch { stamp = String(Date.now()) }
  const hit = factsCache.get(b.path)
  if (hit && hit.key === stamp) return hit.facts
  const facts = isClone ? await cloneFacts(b.path) : await buildFacts(b.path, b.exe)
  factsCache.set(b.path, { key: stamp, facts })
  return facts
}
