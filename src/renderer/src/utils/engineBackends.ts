import type { BackendVersion } from '../../../shared/types'
import { engineAcceptsModel, modelSpecificEngines, DEFAULT_ENGINE, type EngineId } from '../../../shared/engines'

// Which installed build a Template of a given engine runs on. One resolver
// for every consumer (launch, parameter editor, Template form) so a pinned
// choice and "follow the global selection" can never be read two ways.

export { backendsOfEngine, globalBackendOf, restoreGlobalBackend, resolveEngineBackend, resolvePinned, resolveLlamaTarget, type BackendPin } from '../../../shared/backendPin'
import { backendsOfEngine } from '../../../shared/backendPin'

// The engine a new Template should start with for a model: the first
// model-specific engine that is installed and accepts it, else the default
// generic engine. Used once, when the Template form opens.
export function autoEngineFor(meta: any, backends: BackendVersion[], modelPath?: string): EngineId {
  for (const e of modelSpecificEngines()) {
    if (backendsOfEngine(backends, e.id).length > 0 && engineAcceptsModel(e.id, meta, modelPath)) return e.id
  }
  return DEFAULT_ENGINE
}

// A model-specific engine that accepts the model but is not installed, so the
// form can point at the tracker instead of silently using another engine.
export function missingEngineFor(meta: any, backends: BackendVersion[], modelPath?: string): EngineId | null {
  // Several engines can take one format (Basalt and Caldera run .basalt): nothing is missing
  // while one of them is installed.
  if (autoEngineFor(meta, backends, modelPath) !== DEFAULT_ENGINE) return null
  for (const e of modelSpecificEngines()) {
    if (backendsOfEngine(backends, e.id).length === 0 && engineAcceptsModel(e.id, meta, modelPath)) return e.id
  }
  return null
}

// The model-specific engine to suggest for a model: one that is installed first.
export function suggestedEngineFor(meta: any, backends: BackendVersion[], modelPath?: string): EngineId | null {
  const installed = autoEngineFor(meta, backends, modelPath)
  if (installed !== DEFAULT_ENGINE) return installed
  return modelSpecificEngines().find(e => engineAcceptsModel(e.id, meta, modelPath))?.id ?? null
}
