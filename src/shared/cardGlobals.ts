// The app's global Parallel Inference and CPU Threads overrides as values a
// card can map onto its own parameters (see CardOverrides.global).

import { computeRecommendedThreads } from './presetBaselines'

interface GlobalDefaults {
  parallelOverrideEnabled?: boolean
  parallelInferenceMode?: 'unified' | 'separate'
  parallelOverrideValue?: number
  parallelOverrideValueDense?: number
  parallelOverrideValueMoe?: number
  cpuThreadsOverrideEnabled?: boolean
  cpuThreadsOverridePercent?: number
  defaultContextDense?: number
  defaultContextDenseMax?: boolean
  defaultContextMoe?: number
  defaultContextMoeMax?: boolean
  defaultContextDense2x?: boolean
  defaultContextMoe2x?: boolean
}

// The context a new Template asks for under Quick (Overrides > Default Context), one setting for dense models and one
// for mixtures of experts. Each is a number, or "the model's own" by a switch. 0 leaves the context to the engine (no
// flag). A number above the model's own context is capped at it. An unknown model has no context to cap at, so the
// switch then gives a flat 32768.
export const DEFAULT_CONTEXT_DENSE = 32768
export const DEFAULT_CONTEXT_MOE = 65536
export const DEFAULT_CONTEXT_FALLBACK = 32768
export function defaultContextFor(md: GlobalDefaults | null | undefined, isMoe: boolean, modelContext: number | null | undefined): number {
  const useMax = isMoe ? md?.defaultContextMoeMax ?? true : md?.defaultContextDenseMax ?? false
  const model = typeof modelContext === 'number' && modelContext > 0 ? modelContext : null
  if (useMax) return model ?? DEFAULT_CONTEXT_FALLBACK
  const raw = Number(isMoe ? md?.defaultContextMoe : md?.defaultContextDense)
  const value = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : isMoe ? DEFAULT_CONTEXT_MOE : DEFAULT_CONTEXT_DENSE
  if (value === 0) return 0
  return model ? Math.min(value, model) : value
}

export function globalOverrideValues(
  md: GlobalDefaults | null | undefined,
  isMoe: boolean,
  cpu: { physicalCores: number } | null | undefined
): { parallel?: number; threads?: number } {
  const out: { parallel?: number; threads?: number } = {}
  if (md?.parallelOverrideEnabled) {
    out.parallel = md.parallelInferenceMode === 'separate'
      ? Math.max(1, Number(isMoe ? md.parallelOverrideValueMoe : md.parallelOverrideValueDense) || 4)
      : Math.max(1, Number(md.parallelOverrideValue) || 4)
  }
  if (md?.cpuThreadsOverrideEnabled) out.threads = computeRecommendedThreads(cpu, md.cpuThreadsOverridePercent)
  return out
}
