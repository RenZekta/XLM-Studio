// The data folder shared between installations: which settings travel with it, and how a
// Template keeps what only one machine can use (file paths, the pinned build) per machine.

// Settings that describe the person rather than the machine. Folders, installed engines'
// selections, launch behaviour, tokens and harness config paths stay local.
export const SHARED_SETTING_KEYS = [
  'theme', 'modelDefaults', 'baseUrlOverride', 'samplingPresets', 'starredPresetId', 'trackedBackends',
  'engineOverrides', 'kvCacheCheckpoints', 'engineCleanup', 'autoUpdateTrackedEngines', 'autoUpdateBuildTools',
  'harnessOrder'
] as const

// Renderer preferences kept in localStorage that travel with the folder.
export const SHARED_UI_KEYS = ['compactSidebar', 'hexllama_update_notify', 'xlm_param_layouts'] as const

type Obj = Record<string, any>

export interface DataSyncConfig { enabled: boolean; folder: string | null }
export interface DataSyncStatus extends DataSyncConfig {
  // Whether this run reads and writes the folder. It is decided when the app starts.
  active: boolean
  error?: string
}

export function pickShared(settings: Obj): Obj {
  const out: Obj = {}
  for (const k of SHARED_SETTING_KEYS) if (settings[k] !== undefined) out[k] = settings[k]
  return out
}

// `base` with every shared key taken from `from`, including its absence.
export function overlayShared(base: Obj, from: Obj): Obj {
  const out: Obj = { ...base }
  for (const k of SHARED_SETTING_KEYS) {
    if (from[k] === undefined) delete out[k]
    else out[k] = from[k]
  }
  return out
}

const isPath = (v: unknown): v is string => typeof v === 'string' && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(v)
const fileName = (p: string): string => (p.split(/[/\\]/).pop() ?? '').toLowerCase()

interface HostEntry { modelPath?: string; backendKey?: string; backendVersion?: string; backendType?: string | null; paths?: Record<string, string> }

function hostEntry(t: Obj): HostEntry {
  const paths: Record<string, string> = {}
  for (const [k, v] of Object.entries(t.args ?? {})) if (isPath(v)) paths[k] = v
  return { modelPath: t.modelPath, backendKey: t.backendKey, backendVersion: t.backendVersion, backendType: t.backendType ?? null, paths }
}

// A Template about to be written: its current values become this machine's entry.
export function recordHost(next: Obj, previous: Obj | null, host: string): Obj {
  return { ...next, hosts: { ...(next.hosts ?? {}), ...(previous?.hosts ?? {}), [host]: hostEntry(next) } }
}

// A Template as this machine sees it. A saved path applies only while it names the same file as
// the Template does now: another machine may have picked a different model since.
export function applyHost(t: Obj, host: string): Obj {
  if (!t.hosts) return t
  const mine: HostEntry | undefined = t.hosts[host]
  // A machine that never saved this Template follows its own selected build of the pinned repo.
  if (!mine) return { ...t, backendVersion: '', backendType: null }
  const same = (saved: string | undefined, now: unknown): saved is string => !!saved && typeof now === 'string' && fileName(saved) === fileName(now)
  const args = t.args ? { ...t.args } : t.args
  for (const [k, v] of Object.entries(mine.paths ?? {})) if (args && same(v, args[k])) args[k] = v
  return {
    ...t,
    modelPath: same(mine.modelPath, t.modelPath) ? mine.modelPath : t.modelPath,
    backendKey: mine.backendKey ?? t.backendKey,
    backendVersion: mine.backendVersion ?? '',
    backendType: mine.backendType ?? null,
    args
  }
}
