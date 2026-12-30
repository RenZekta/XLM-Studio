// Which Template a request on a proxied port is for. Pure, so it can be verified without Electron.

export interface RouteTemplate {
  id: string
  name: string
  // What the server answers to: --alias, else the name.
  modelId: string
  modelPath?: string
  main: boolean
}

export type RouteVia = 'name' | 'match' | 'running' | 'main' | 'handover'

export type Route =
  | { target: string; via: RouteVia; warning?: string }
  | { error: string }

// A model switch an agent made over MCP: its harness keeps sending the old name.
export interface Handover { from: Set<string>; to: string }

const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const fileStem = (p: string | undefined): string => (p?.split(/[/\\]/).pop() ?? '').replace(/\.(gguf|strata|basalt|rad|bin|ggml)$/i, '')

export function findExact(requested: string, templates: RouteTemplate[]): RouteTemplate | null {
  // Some harnesses put their provider id in front of the model name.
  const names = [...new Set([requested, requested.replace(/^xlm-studio(-\d+)*\//i, '')])]
  for (const n of names) {
    const hit = templates.find(t => t.modelId === n) ?? templates.find(t => t.name === n)
    if (hit) return hit
  }
  for (const n of names) {
    const lower = n.toLowerCase()
    const hits = templates.filter(t => t.modelId.toLowerCase() === lower || t.name.toLowerCase() === lower)
    if (hits.length === 1) return hits[0]
  }
  return null
}

// Templates a generic model name could mean: it is part of their name or model file name, or every
// word of it starts a word there.
export function findMatches(requested: string, templates: RouteTemplate[]): RouteTemplate[] {
  const asked = requested.slice(requested.lastIndexOf('/') + 1).replace(/:latest$/i, '')
  const whole = flat(asked)
  const asks = words(asked)
  if (asks.length === 0) return []
  return templates.filter(t => [t.modelId, t.name, fileStem(t.modelPath)].some(s => {
    if (whole.length >= 3 && flat(s).includes(whole)) return true
    const have = words(s)
    return asks.every(w => have.some(h => h === w || (w.length >= 3 && h.startsWith(w))))
  }))
}

export function decideRoute(o: {
  requested: string | null
  // The Templates of the requested port.
  templates: RouteTemplate[]
  running: string | null
  port: number
  handover?: Handover
}): Route {
  const { requested, templates, running } = o
  let matches = 0
  if (requested) {
    const exact = findExact(requested, templates)
    if (exact) {
      if (running && o.handover?.to === running && o.handover.from.has(exact.id)) return { target: running, via: 'handover' }
      return { target: exact.id, via: 'name' }
    }
    const found = findMatches(requested, templates)
    if (found.length === 1) return { target: found[0].id, via: 'match' }
    matches = found.length
  }
  if (running) return { target: running, via: 'running' }

  const why = !requested ? 'The request names no model'
    : matches > 1 ? `"${requested}" matches ${matches} Templates`
    : `No Template matches "${requested}"`
  const main = templates.find(t => t.main)
  if (main) return { target: main.id, via: 'main', warning: `${why}. Starting "${main.name}", the Main Template of port ${o.port}.` }
  const list = templates.map(t => t.modelId).join(', ')
  return { error: `${why} and port ${o.port} has no Main Template. ${list ? `Templates on this port: ${list}` : 'No Template uses this port.'}` }
}

export interface ReverseProxyStatus {
  enabled: boolean
  soleRun: boolean
  idleUnloadMinutes: number
  queueTimeoutMinutes: number
  queue: {
    waiting: { until: number; template: string | null; soleRun: boolean } | null
    queued: number
    loading: string | null
    blockedBy: string | null
  }
  ports: number[]
  errors: { port: number; error: string }[]
}
