import { buildLogId, isBuildLogId } from './sourceBuild'

// What the Logs view and the `logs` MCP tool share: where a log line came from, how the sources
// are listed, and how a stretch of lines is picked.

export const LOG_LINES_PER_SOURCE = 10000
export const BUILD_TOOLS_LOG_ID = 'build:tools'

export interface LogLine {
  id: string
  name: string
  // 'stdout' / 'stderr' are the engine's own output, 'app' the app's lifecycle and error events.
  stream: 'stdout' | 'stderr' | 'app'
  line: string
  ts: number
  seq?: number
}

// A model's lines carry the Template id; everything the app runs for engines and harnesses carries
// a build id (build:<tracker or harness id>:<what ran>).
export type LogSourceKind = 'model' | 'engine' | 'harness' | 'other'

export function logSourceKind(id: string): LogSourceKind {
  if (!isBuildLogId(id)) return 'model'
  if (id.endsWith(':harness')) return 'harness'
  if (id === BUILD_TOOLS_LOG_ID || id === buildLogId('app', 'update')) return 'other'
  return 'engine'
}

export interface LogSource { id: string; name: string; kind: LogSourceKind }

// The sources the Logs view offers: the models that are running, then every build, install,
// harness and update that has logged, named by its first line.
export function listLogSources(lines: readonly { id: string; name: string }[], runningModels: readonly { id: string; name: string }[]): LogSource[] {
  const seen = new Map<string, string>()
  for (const l of lines) if (isBuildLogId(l.id) && !seen.has(l.id)) seen.set(l.id, l.name)
  return [
    ...runningModels.map(m => ({ id: m.id, name: m.name, kind: 'model' as const })),
    ...[...seen].map(([id, name]) => ({ id, name, kind: logSourceKind(id) }))
  ]
}

export type LogCategory = 'engines' | 'harnesses'

export function sourceInCategory(source: LogSource, category: LogCategory): boolean {
  return source.kind === (category === 'engines' ? 'engine' : 'harness')
}

// The first or last n of a list; no n keeps all.
export function takeLines<T>(items: readonly T[], n: number | undefined, from: 'end' | 'beginning'): T[] {
  if (n === undefined || n >= items.length) return [...items]
  return from === 'end' ? items.slice(items.length - n) : items.slice(0, n)
}

export function formatLogLine(l: LogLine, withName = true): string {
  return `[${new Date(l.ts).toISOString()}] [${l.stream}]${withName ? ` [${l.name}]` : ''} ${l.line}`
}
