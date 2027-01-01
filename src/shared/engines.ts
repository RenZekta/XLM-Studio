// Engine registry. An engine is a whole inference program (llama.cpp,
// Strata). A repo is one source of an engine (a fork), and a backend is the
// GPU runtime of one build (cuda, vulkan, rocm, ...). Everything that differs
// between engines is described here so call sites branch on capabilities, not
// on engine names.

import { cardSdkKinds, type EngineCard } from './engineCard'
import { NO_GPU_SCORES, type GpuScores } from './gpuScore'

// Built-in engines have ids of their own; any other id belongs to an engine
// card (see engineCard.ts) and exists only while its card is loaded.
export type BuiltinEngineId = 'llama.cpp' | 'strata'
export type EngineId = string

// 'generic' engines run any compatible model. 'model-specific' engines run a
// fixed set of models and are only auto-selected for those.
export type EngineKind = 'generic' | 'model-specific'

// How an engine is installed and updated: 'release' downloads a GitHub
// release asset into <repo>/<backend>/<version>/, 'git' clones the repo into
// <repo>/<clone>/ and updates it with git, 'local' is a folder the user placed
// in the engines folder and is never touched.
export type InstallKind = 'release' | 'git' | 'local'

export interface EngineCapabilities {
  gpuLayers: boolean
  // 'builds': the backend is a filter over installed builds.
  // 'flag': one install, the backend is a launch flag.
  backendSelection: 'builds' | 'flag'
  // Common/Full parameter view toggle (only worth having for large schemas).
  paramViewModes: boolean
  slotCheckpoints: boolean
  autoFit: boolean
  // Sampling defaults are passed as launch flags.
  samplingFlags: boolean
  vramEstimator: 'llama' | 'strata' | 'none'
}

export interface EngineDef {
  id: EngineId
  label: string
  kind: EngineKind
  install: InstallKind
  caps: EngineCapabilities
  // Label of the Template control that picks a build of this engine.
  buildLabel: string
  followLabel: string
  // Set for engines defined by a card.
  card?: EngineCard
  // Accepted model file extensions. When present, this is a hard format limit.
  modelExtensions?: string[]
  // See EngineCard.priority.
  priority?: number
  // The GGUF architectures an engine runs, when its installed build cannot be asked.
  architectures?: string[]
  // The Template names an engine whose card is not loaded.
  missing?: boolean
}

export const DEFAULT_ENGINE: EngineId = 'llama.cpp'

// Template arg: Open Chat shows the engine's own web page instead of llama.cpp's UI.
export const ENGINE_CHAT_UI_KEY = '__engineChatUi'

export const ENGINES: Record<EngineId, EngineDef> = {
  'llama.cpp': {
    id: 'llama.cpp',
    label: 'llama.cpp',
    kind: 'generic',
    install: 'release',
    caps: {
      gpuLayers: true,
      backendSelection: 'builds',
      paramViewModes: true,
      slotCheckpoints: true,
      autoFit: true,
      samplingFlags: true,
      vramEstimator: 'llama'
    },
    buildLabel: 'Backend version',
    followLabel: 'Follow global backend'
  },
  strata: {
    id: 'strata',
    label: 'Strata',
    kind: 'model-specific',
    modelExtensions: ['.gguf', '.strata'],
    install: 'git',
    caps: {
      gpuLayers: false,
      backendSelection: 'flag',
      paramViewModes: false,
      slotCheckpoints: true,
      autoFit: false,
      samplingFlags: false,
      vramEstimator: 'strata'
    },
    buildLabel: 'Engine version',
    followLabel: 'Follow global repo'
  }
}

const BUILTIN_IDS: BuiltinEngineId[] = ['llama.cpp', 'strata']

// Kept in place so every importer sees engines added or removed by cards.
export const ENGINE_IDS: EngineId[] = [...BUILTIN_IDS]

export function isBuiltinEngine(id: unknown): id is BuiltinEngineId {
  return id === 'llama.cpp' || id === 'strata'
}

export function isEngineId(x: unknown): x is EngineId {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(ENGINES, x)
}

// Replaces the engines that come from cards. Built-in ids are never taken.
// `builtinPriorities` comes from the cards of the built-in engines.
export function registerCardEngines(defs: EngineDef[], builtinPriorities: Partial<Record<BuiltinEngineId, number>> = {}): void {
  for (const id of BUILTIN_IDS) ENGINES[id].priority = builtinPriorities[id]
  for (const id of Object.keys(ENGINES)) if (!isBuiltinEngine(id)) delete ENGINES[id]
  ENGINE_IDS.length = 0
  ENGINE_IDS.push(...BUILTIN_IDS)
  for (const def of defs) {
    if (isBuiltinEngine(def.id) || ENGINES[def.id]) continue
    ENGINES[def.id] = def
    ENGINE_IDS.push(def.id)
  }
}

// Templates and installs saved before engines existed carry no engine field.
// An id with no loaded card is kept as it is, so the Template reads as missing
// its engine instead of silently becoming a llama.cpp one.
export function engineOf(x?: { engine?: string | null } | string | null): EngineId {
  const raw = typeof x === 'string' ? x : x?.engine
  return typeof raw === 'string' && raw ? raw : DEFAULT_ENGINE
}

export function engineDef(x?: { engine?: string | null } | string | null): EngineDef {
  const id = engineOf(x)
  return ENGINES[id] ?? {
    id,
    label: `${id} (card missing)`,
    kind: 'generic',
    install: 'local',
    caps: { gpuLayers: false, backendSelection: 'flag', paramViewModes: false, slotCheckpoints: false, autoFit: false, samplingFlags: false, vramEstimator: 'none' },
    buildLabel: 'Engine version',
    followLabel: 'Follow global repo',
    missing: true
  }
}

export function modelSpecificEngines(): EngineDef[] {
  return ENGINE_IDS.map(id => ENGINES[id]).filter(e => e.kind === 'model-specific')
}

// A declared extension list is a hard format limit. Strata also requires a
// positive fingerprint verdict. Architecture-probing engines need model
// metadata here; preferredEnginesFor applies the actual architecture list.
export function engineAcceptsModel(engine: EngineId, meta: { strata?: { kind?: string }; architecture?: string | null } | null | undefined, modelPath?: string): boolean {
  const def = engineDef(engine)
  const matchesFormat = !!modelPath && !!def.modelExtensions?.some(ext => modelPath.toLowerCase().endsWith(ext))
  if (engine === 'strata') {
    if (modelPath && !matchesFormat) return false
    return meta?.strata?.kind === 'known' || meta?.strata?.kind === 'layout'
  }
  if (def.modelExtensions) return matchesFormat
  if (def.kind === 'generic') return true
  if (def.architectures || def.card?.launch.probe) return !!meta?.architecture
  return false
}

export function isPreferredEngine(def: EngineDef): boolean {
  return def.kind === 'model-specific' || (def.priority ?? 0) > 0
}

let gpuScores: GpuScores = NO_GPU_SCORES
let gpuScoresKnown = false

export function setGpuScores(scores: GpuScores): void {
  gpuScores = scores
  gpuScoresKnown = true
}

// How well this machine's GPUs suit the SDKs an engine builds against. NVIDIA wins a tie.
export function gpuFit(def: EngineDef): number {
  const kinds = cardSdkKinds(def.card?.engine.sdk)
  const cuda = kinds.includes('cuda') ? gpuScores.cuda : 0
  const rocm = kinds.includes('rocm') ? gpuScores.rocm : 0
  return Math.max(cuda ? cuda + 0.1 : 0, rocm)
}

// Until detection answers, keep the existing priority-based suggestion.
export function gpuCompatible(def: EngineDef): boolean {
  const sdk = def.card?.engine.sdk
  if (!sdk || !gpuScoresKnown) return true
  const kinds = cardSdkKinds(def.card?.engine.sdk)
  return (kinds.includes('cuda') && gpuScores.cuda > 0) || (kinds.includes('rocm') && gpuScores.rocm > 0)
}

// The engines chosen ahead of the generic ones for a model, best first. `built` holds what each
// installed engine answered when asked for its architectures.
export function preferredEnginesFor(meta: Parameters<typeof engineAcceptsModel>[1], modelPath?: string, built: Partial<Record<EngineId, string[] | null>> = {}): EngineDef[] {
  // A non-GGUF extension is an own-format match; architecture matching must
  // not admit an engine that does not accept that format.
  const ownFormat = (def: EngineDef) => !!def.modelExtensions?.some(e => e !== '.gguf' && modelPath?.toLowerCase().endsWith(e))
  const architectureSpecific = (def: EngineDef) => !!def.card?.launch.probe || !!def.architectures
  const bothVendors = gpuScoresKnown && gpuScores.cuda > 0 && gpuScores.rocm > 0
  const compare = (a: EngineDef, b: EngineDef) => {
    const aFit = gpuFit(a), bFit = gpuFit(b)
    // With both vendors present, GPU fit is the primary key and priority is
    // the tie-breaker. NVIDIA still wins an equal fit through gpuFit.
    if (bothVendors) return bFit - aFit || (b.priority ?? 0) - (a.priority ?? 0)
    return (b.priority ?? 0) - (a.priority ?? 0) || bFit - aFit
  }
  const runs = (def: EngineDef): boolean => {
    if (!engineAcceptsModel(def.id, meta, modelPath)) return false
    if (ownFormat(def)) return true
    if (architectureSpecific(def)) {
      const list = built[def.id] ?? def.architectures
      return !!meta?.architecture && !!list?.includes(meta.architecture) && !modelPath?.toLowerCase().endsWith('.basalt')
    }
    return def.kind === 'model-specific' || !!def.modelExtensions
  }
  return ENGINE_IDS.map(id => ENGINES[id]).filter(e => gpuCompatible(e) && (isPreferredEngine(e) || ownFormat(e)) && runs(e))
    .sort(compare)
}
