import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'fs'
import * as os from 'os'
import { join, relative, resolve, sep } from 'path'
import { applyHost, pickShared, recordHost, type DataSyncConfig, type DataSyncStatus } from '../shared/dataSync'
import { writeFileSyncAtomic } from './settingsGuard'

// Where the person's data lives for this run. It is fixed at start, so no open window or cached
// list can carry one folder's contents into the other; a change takes effect on restart.

const MARKER = 'xlm-studio-data.json'
const SETTINGS = 'settings.json'
const DATA_ITEMS = ['templates', 'template-folders.json', 'engine-cards', 'perf-sessions']

let appRoot = ''
let status: DataSyncStatus = { enabled: false, folder: null, active: false }

export const machineId = (): string => `${process.platform}/${os.hostname()}`

const readJson = (file: string): any => {
  try { return JSON.parse(readFileSync(file, 'utf-8')) } catch { return null }
}

export function readSyncConfig(root: string): DataSyncConfig {
  const c = readJson(join(root, SETTINGS))?.dataSync
  return { enabled: c?.enabled === true, folder: typeof c?.folder === 'string' && c.folder ? c.folder : null }
}

export function folderProblem(root: string, folder: string): string | null {
  try { if (!statSync(folder).isDirectory()) return 'Not a folder.' } catch { return 'The folder is not available.' }
  const inside = relative(resolve(root), resolve(folder))
  if (inside === '' || DATA_ITEMS.some(i => inside === i || inside.startsWith(i + sep))) return 'Pick a folder outside the app\'s own data.'
  return null
}

// Notes this machine's paths and pins on the Templates it brought, so they survive another
// machine saving over them.
function recordSeeded(dir: string): void {
  for (const name of readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const t = readJson(join(dir, name))
    if (t) writeFileSyncAtomic(join(dir, name), JSON.stringify(recordHost(t, null, machineId()), null, 2))
  }
}

// Copies this installation's data into a folder that holds none yet. What the folder already
// has is used as it is.
function seed(folder: string): void {
  if (existsSync(join(folder, MARKER))) return
  for (const item of DATA_ITEMS) {
    const from = join(appRoot, item)
    if (!existsSync(from) || existsSync(join(folder, item))) continue
    cpSync(from, join(folder, item), { recursive: true })
    if (item === 'templates') recordSeeded(join(folder, item))
  }
  if (!existsSync(join(folder, SETTINGS))) {
    writeFileSyncAtomic(join(folder, SETTINGS), JSON.stringify(pickShared(readJson(join(appRoot, SETTINGS)) ?? {}), null, 2))
  }
  writeFileSyncAtomic(join(folder, MARKER), JSON.stringify({ version: 1, createdBy: machineId() }, null, 2))
}

export function initDataSync(root: string): string {
  appRoot = root
  status = { ...readSyncConfig(root), active: false }
  if (!status.enabled || !status.folder) return root
  const problem = folderProblem(root, status.folder)
  if (!problem) {
    try {
      seed(status.folder)
      mkdirSync(join(status.folder, 'templates'), { recursive: true })
      status.active = true
      return status.folder
    } catch (err) { status.error = (err as Error).message }
  } else status.error = problem
  return root
}

export const dataSyncStatus = (): DataSyncStatus => ({ ...status, ...readSyncConfig(appRoot) })
export const syncActive = (): boolean => status.active

// The folder's settings, or null when they cannot be read right now (drive unplugged).
let lastShared: Record<string, unknown> | null = null
export function readSharedSettings(): Record<string, unknown> | null {
  if (!status.active) return null
  const read = readJson(join(status.folder!, SETTINGS))
  if (read && typeof read === 'object') lastShared = read
  return lastShared
}

export function writeSharedSettings(settings: Record<string, unknown>): void {
  if (!status.active || !existsSync(join(status.folder!, MARKER))) return
  // A file that is there but has never been read holds settings this run does not know.
  if (existsSync(join(status.folder!, SETTINGS)) && !readSharedSettings()) return
  const next = pickShared(settings)
  lastShared = next
  writeFileSyncAtomic(join(status.folder!, SETTINGS), JSON.stringify(next, null, 2))
}

export const forThisMachine = <T extends Record<string, any>>(t: T): T => (status.active ? applyHost(t, machineId()) as T : t)
export const fromThisMachine = <T extends Record<string, any>>(next: T, previous: Record<string, any> | null): T =>
  (status.active ? recordHost(next, previous, machineId()) as T : next)

export function readUiPrefs(): Record<string, string> | null {
  if (!status.active) return null
  return readJson(join(status.folder!, 'ui-prefs.json')) ?? {}
}
export function writeUiPrefs(prefs: Record<string, string>): void {
  if (!status.active || !existsSync(join(status.folder!, MARKER))) return
  writeFileSyncAtomic(join(status.folder!, 'ui-prefs.json'), JSON.stringify(prefs, null, 2))
}
