import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, watch, writeFileSync } from 'fs'
import { dirname, extname, join } from 'path'
import type { SpawnOptions } from 'child_process'
import { cardLauncherCandidates, cardToEngineDef, findLauncher, validateEngineCard, type EngineCard, type ForkCard } from '../shared/engineCard'
import { registerCardEngines } from '../shared/engines'
import { cardWarnings, formatCardReport } from '../shared/cardReport'
import type { BackendVersion } from '../shared/types'
import { BACKEND_TYPE_MARKER } from './buildPlatform'

// Built-in cards ship with the app (read-only). Custom cards live in the data
// folder next to the Templates; a custom card with a built-in card's id
// replaces it. A card is an engine card (a program XLM Studio starts) or a fork
// card (a llama.cpp fork XLM Studio builds and runs itself).

export interface LoadedCard {
  file: string
  source: 'built-in' | 'custom'
  kind: 'engine' | 'fork'
  // Set when the file is a valid engine card / a valid fork card.
  card: EngineCard | null
  fork: ForkCard | null
  // Read from the file even when it is not valid.
  id: string
  errors: string[]
  warnings: string[]
  // A built-in card of the same id exists and this card takes its place.
  replaces?: boolean
}

let loaded: LoadedCard[] = []
let active = new Map<string, EngineCard>()
let activeForks = new Map<string, ForkCard>()
// The fork cards shipped with the app (a custom card with the same id replaces one).
let builtinForks = new Set<string>()
// The cards of the app's own engines: they supply the parameter list and are not card engines.
let nativeCards = new Map<string, EngineCard>()
let dirs: { builtin: string; custom: string } = { builtin: '', custom: '' }
// The args llama.cpp's own parameter list already has, to warn about copies.
let baseArgs: () => string[] = () => []

const ERRORS_SUFFIX = '.errors.txt'

function readCardFiles(dir: string, source: LoadedCard['source']): LoadedCard[] {
  if (!dir || !existsSync(dir)) return []
  const out: LoadedCard[] = []
  for (const name of readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json')).sort()) {
    const file = join(dir, name)
    const stem = name.replace(/\.json$/i, '')
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(file, 'utf-8'))
    } catch (err) {
      out.push({ file, source, kind: 'engine', card: null, fork: null, id: stem, errors: [`Not valid JSON: ${(err as Error).message}`], warnings: [] })
      continue
    }
    // A card shipped for one of the app's own engines (llama.cpp, Strata) is read in native mode.
    const v = validateEngineCard(raw, { native: source === 'built-in' && !!(raw && typeof raw === 'object' && !Array.isArray(raw) && typeof (raw as { native?: unknown }).native === 'string') })
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { id?: unknown; extends?: unknown }) : null
    const id = v.card?.id ?? v.fork?.id ?? (typeof obj?.id === 'string' ? obj.id : stem)
    out.push({ file, source, kind: obj?.extends !== undefined ? 'fork' : 'engine', card: v.card, fork: v.fork ?? null, id, errors: v.errors, warnings: cardWarnings(v) })
  }
  return out
}

// Next to a custom card, so whoever wrote it (often an agent) can read what to
// fix. Removed once the card is valid and has nothing to warn about.
function syncErrorFile(c: LoadedCard): void {
  if (c.source !== 'custom') return
  const report = c.file.replace(/\.json$/i, ERRORS_SUFFIX)
  try {
    if (c.errors.length === 0 && c.warnings.length === 0) { if (existsSync(report)) unlinkSync(report); return }
    writeFileSync(report, formatCardReport({ card: c.card, errors: c.errors, warnings: c.warnings }, process.platform))
  } catch { /* the list in Settings shows the same text */ }
}

const isValid = (c: LoadedCard): boolean => !!(c.card || c.fork)

export function refreshEngineCards(): LoadedCard[] {
  const builtin = readCardFiles(dirs.builtin, 'built-in')
  const custom = readCardFiles(dirs.custom, 'custom')
  const byId = new Map<string, LoadedCard>()
  for (const c of builtin) if (isValid(c)) byId.set(c.id, c)
  for (const c of custom) {
    if (!isValid(c)) continue
    const prior = byId.get(c.id)
    if (prior?.source === 'custom') {
      c.errors.push(`Another card already uses the id "${c.id}" (${prior.file})`)
      c.card = null
      c.fork = null
    } else {
      if (prior) c.replaces = true
      byId.set(c.id, c)
    }
  }
  loaded = [...builtin, ...custom]
  active = new Map()
  activeForks = new Map()
  builtinForks = new Set()
  nativeCards = new Map()
  let base: Set<string> | null = null
  // The parameter lists of the app's own engines come first: fork cards are checked against llama.cpp's.
  for (const c of byId.values()) if (c.card?.native !== undefined) nativeCards.set(c.card.id, c.card)
  for (const c of byId.values()) {
    if (c.card && c.card.native === undefined) active.set(c.card.id, c.card)
    if (c.fork) {
      activeForks.set(c.fork.id, c.fork)
      if (c.source === 'built-in') builtinForks.add(c.fork.id)
      // A parameter llama.cpp already has is shown once, from its own list.
      base ??= new Set(baseArgs())
      for (const cat of c.fork.params?.categories ?? []) {
        for (const cmd of cat.commands) {
          if (base.has(cmd.arg)) c.warnings.push(`${cmd.arg} is already a built-in llama.cpp parameter; the card's copy is ignored. List only what the fork adds.`)
        }
      }
    }
  }
  for (const c of custom) syncErrorFile(c)
  registerCardEngines(Array.from(active.values(), cardToEngineDef), Object.fromEntries(Array.from(nativeCards, ([id, c]) => [id, c.priority])))
  return loaded
}

export function initEngineCards(builtinDir: string, customDir: string, onChange: () => void, baseArgsOf?: () => string[]): void {
  dirs = { builtin: builtinDir, custom: customDir }
  if (baseArgsOf) baseArgs = baseArgsOf
  try { mkdirSync(customDir, { recursive: true }) } catch { /* listing then shows nothing */ }
  refreshEngineCards()
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    // An editor saves in several steps, so changes are read once they settle.
    watch(customDir, { persistent: false }, (_e, name) => {
      if (name && name.toLowerCase().endsWith(ERRORS_SUFFIX)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; refreshEngineCards(); onChange() }, 400)
    })
  } catch { /* cards are then read at start and on refresh */ }
}

export function listLoadedCards(): LoadedCard[] {
  return loaded
}

export function customCardsDir(): string {
  return dirs.custom
}

// The card in effect for an engine id (a custom card wins over a built-in one).
export function engineCardOf(id: string): EngineCard | null {
  return active.get(id) ?? null
}

// The card of one of the app's own engines (llama.cpp, Strata), where its parameter list is kept.
export function nativeCardOf(id: string): EngineCard | null {
  return nativeCards.get(id) ?? null
}

// The fork cards in effect, merged into the Engine Tracker's list.
export function activeForkCards(): ForkCard[] {
  return Array.from(activeForks.values())
}

// The fork cards that ship with the app: their built-in tracker entries take their parameters from them.
export function builtinForkCards(): ForkCard[] {
  return activeForkCards().filter(f => builtinForks.has(f.id))
}

// Tracker entries of card engines, by folder. A branch or fork of a card's
// engine added by hand has a folder of its own, which is not the card's.
let trackedFolders = new Map<string, { card: string; name: string }>()

export function setCardTrackedFolders(tracked: { folderName: string; name: string; engine?: string }[]): void {
  trackedFolders = new Map()
  for (const t of tracked) if (t.engine && active.has(t.engine)) trackedFolders.set(t.folderName.toLowerCase(), { card: t.engine, name: t.name })
}

// The card an engines-folder entry belongs to, and the name its tracker entry
// gives it (the card's label when there is no entry).
// The engine cards in effect.
export function activeEngineCards(): EngineCard[] {
  return Array.from(active.values())
}

export function cardForFolder(folder: string): { card: EngineCard; name: string } | null {
  const key = folder.toLowerCase()
  const tracked = trackedFolders.get(key)
  const own = tracked ? active.get(tracked.card) : undefined
  if (own) return { card: own, name: tracked!.name }
  for (const card of active.values()) if (card.engine.folder.toLowerCase() === key) return { card, name: card.label }
  return null
}

// Installs of a card's engine: each folder of <engines>/<folder>/ that holds
// the launcher is one version, or the folder itself when it holds the launcher.
// Downloaded releases are <folder>/<type>/<tag>/, in a type folder that says so
// with a marker file, the way a llama.cpp download is laid out.
export function scanCardEngine(card: EngineCard, label: string, forkDir: string, folderName: string, rootDir: string, rootIndex: number, external: boolean): BackendVersion[] {
  const candidates = cardLauncherCandidates(card, process.platform)
  if (candidates.length === 0) return []
  const fs = { exists: (p: string) => existsSync(p), list: (p: string) => { try { return readdirSync(p) } catch { return [] } } }
  const make = (name: string, path: string, launcher: string, type: string | null = null): BackendVersion => ({
    id: type ? `${rootIndex}::${folderName}::${type}::${name}` : `${rootIndex}::${folderName}::${name}`,
    name,
    displayName: name === 'local' ? label : `${label} (${name})`,
    backendKey: folderName,
    backendType: type,
    version: name,
    path,
    exe: launcher,
    hasCommands: false,
    engine: card.id,
    rootDir,
    external
  })
  const versions: BackendVersion[] = []
  try {
    for (const d of readdirSync(forkDir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue
      const path = join(forkDir, d.name)
      if (existsSync(join(path, BACKEND_TYPE_MARKER))) {
        for (const v of readdirSync(path, { withFileTypes: true })) {
          if (!v.isDirectory() || v.name.startsWith('.')) continue
          const vPath = join(path, v.name)
          const vLauncher = findLauncher(vPath, candidates, fs)
          if (vLauncher) versions.push(make(v.name, vPath, vLauncher, d.name))
        }
        continue
      }
      const launcher = findLauncher(path, candidates, fs)
      if (launcher) versions.push(make(d.name, path, launcher))
    }
  } catch { /* unreadable folder: nothing installed */ }
  if (versions.length === 0) {
    const launcher = findLauncher(forkDir, candidates, fs)
    if (launcher) versions.push(make('local', forkDir, launcher))
  }
  return versions.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
}

export interface CardSpawnSpec { command: string; args: string[]; options: SpawnOptions }

// The launcher runs through the interpreter its extension implies. Output is
// read from pipes and stdin is closed, so a script that waits for a keypress
// returns instead.
export function buildCardSpawn(launcherPath: string, argv: string[], extraEnv: Record<string, string>): CardSpawnSpec | { error: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...extraEnv }
  const stdio: SpawnOptions['stdio'] = ['ignore', 'pipe', 'pipe']
  const ext = extname(launcherPath).toLowerCase()
  const cwd = dirname(launcherPath)
  const win = process.platform === 'win32'
  if (win && (ext === '.bat' || ext === '.cmd')) {
    const bad = argv.find(a => /["%]/.test(a))
    if (bad) return { error: `A .bat launcher cannot take "${bad}" safely because it contains a quote or percent sign.` }
    const line = [launcherPath, ...argv].map(a => `"${a}"`).join(' ')
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      options: { cwd, env, stdio, windowsVerbatimArguments: true, windowsHide: true }
    }
  }
  const options: SpawnOptions = { cwd, env, stdio, detached: !win, windowsHide: true }
  if (ext === '.ps1') return { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcherPath, ...argv], options }
  if (ext === '.py') return { command: win ? 'python' : 'python3', args: [launcherPath, ...argv], options }
  if (ext === '.sh') return { command: 'bash', args: [launcherPath, ...argv], options }
  return { command: launcherPath, args: argv, options }
}
