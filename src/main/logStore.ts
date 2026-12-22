import { LOG_LINES_PER_SOURCE, type LogLine } from '../shared/logSources'

// Every line the Logs view receives, kept here as well so the `logs` MCP tool can read them
// with no window open. Each source keeps its own last LOG_LINES_PER_SOURCE lines, as the view does.

const bySource = new Map<string, LogLine[]>()
let seq = 0

export function recordLog(entry: Omit<LogLine, 'seq'>): void {
  let list = bySource.get(entry.id)
  if (!list) { list = []; bySource.set(entry.id, list) }
  list.push({ ...entry, seq: ++seq })
  // Trimmed in chunks so a chatty source does not shift the array on every line.
  if (list.length >= LOG_LINES_PER_SOURCE + 500) list.splice(0, list.length - LOG_LINES_PER_SOURCE)
}

function kept(list: LogLine[]): LogLine[] {
  return list.length > LOG_LINES_PER_SOURCE ? list.slice(list.length - LOG_LINES_PER_SOURCE) : list
}

export function logsOfSource(id: string): LogLine[] {
  return kept(bySource.get(id) ?? [])
}

// All sources in the order the lines arrived.
export function allLogs(): LogLine[] {
  const merged: LogLine[] = []
  for (const list of bySource.values()) merged.push(...kept(list))
  return merged.sort((a, b) => a.seq! - b.seq!)
}

export function clearLogStore(): void {
  bySource.clear()
}
