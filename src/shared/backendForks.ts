// Fork-specific backend knowledge shared by the main process (tracked-backend
// definitions, commands schema), the renderer (defaults, arg pruning) and the
// MCP layer. Keeping it in one place stops the schema, the Quick baseline and
// the VRAM estimator from drifting apart per fork.

import type { TrackedBackend } from './types'

export const TURBOQUANT_BACKEND_KEY = 'atomic-llama-cpp-turboquant'
export const BEELLAMA_BACKEND_KEY = 'beellama.cpp'

// A branch followed from the same repo keeps the folder name plus "@branch".
export function isTurboQuantBackendKey(backendKey: string | undefined | null): boolean {
  return !!backendKey && (backendKey === TURBOQUANT_BACKEND_KEY || backendKey.startsWith(TURBOQUANT_BACKEND_KEY + '@'))
}

// Also matches the owner-qualified folder ("beellama.cpp-anbeeld") that the
// custom tracker generates for the same repo, so a backend installed before
// BeeLlama became built-in keeps its fork behavior, and the "@branch" form of
// a branch followed from the same repo.
export function isBeeLlamaBackendKey(backendKey: string | undefined | null): boolean {
  return !!backendKey && /^beellama\.cpp(-anbeeld(-\d+)?)?(@.+)?$/i.test(backendKey)
}

// Every arg that a fork's tracker entry adds to the llama.cpp schema. A template
// that moves to a backend whose schema lacks one of these must drop it, since
// llama-server rejects unknown arguments.
export function forkOnlyArgs(tracked: Pick<TrackedBackend, 'extraCommands'>[]): Set<string> {
  return new Set(tracked.flatMap(t => (t.extraCommands ?? []).flatMap(cat => cat.commands.map(c => c.arg))))
}
