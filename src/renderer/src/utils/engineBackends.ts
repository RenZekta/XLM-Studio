import type { BackendVersion } from '../../../shared/types'
import { preferredEnginesFor, DEFAULT_ENGINE, type EngineId } from '../../../shared/engines'

// Which installed build a Template of a given engine runs on. One resolver
// for every consumer (launch, parameter editor, Template form) so a pinned
// choice and "follow the global selection" can never be read two ways.

export { backendsOfEngine, globalBackendOf, restoreGlobalBackend, resolveEngineBackend, resolvePinned, resolveLlamaTarget, type BackendPin } from '../../../shared/backendPin'
import { backendsOfEngine } from '../../../shared/backendPin'

// What installed engines answered when asked which architectures they run.
export type EngineArchs = Partial<Record<EngineId, string[] | null>>

// The engine a new Template should start with for a model: the installed one with the highest
// priority that runs it (see preferredEnginesFor), else the default generic engine.
export function autoEngineFor(meta: any, backends: BackendVersion[], modelPath?: string, built?: EngineArchs): EngineId {
  return preferredEnginesFor(meta, modelPath, built).find(e => backendsOfEngine(backends, e.id).length > 0)?.id ?? DEFAULT_ENGINE
}

// A preferred engine that accepts the model but is not installed, so the
// form can point at the tracker instead of silently using another engine.
export function missingEngineFor(meta: any, backends: BackendVersion[], modelPath?: string, built?: EngineArchs): EngineId | null {
  // Several engines can take one format (Basalt and Caldera run .basalt): nothing is missing
  // while one of them is installed.
  if (autoEngineFor(meta, backends, modelPath, built) !== DEFAULT_ENGINE) return null
  return preferredEnginesFor(meta, modelPath, built).find(e => backendsOfEngine(backends, e.id).length === 0)?.id ?? null
}

// The engine to suggest for a model: one that is installed first.
export function suggestedEngineFor(meta: any, backends: BackendVersion[], modelPath?: string, built?: EngineArchs): EngineId | null {
  const installed = autoEngineFor(meta, backends, modelPath, built)
  if (installed !== DEFAULT_ENGINE) return installed
  return preferredEnginesFor(meta, modelPath, built)[0]?.id ?? null
}
