// A benchmark's results as Markdown: the table for the clipboard, a short document for a file.

export interface BenchmarkRow {
  prompt: string
  kind: 'cold' | 'warm'
  ttftMs: number
  totalMs: number
  tokensPredicted: number
  genTps: number
  promptTokens?: number
  promptTps?: number
}

const HEADS = ['Prompt', 'Run', 'Read (tok)', 'Read (t/s)', 'First token (s)', 'Written (tok)', 'Write (t/s)', 'Total (s)']
// Prompt and run are text; the rest are numbers.
const ALIGN = ['---', '---', '---:', '---:', '---:', '---:', '---:', '---:']
const PROMPT_CHARS = 48

const seconds = (ms: number): string => (ms / 1000).toFixed(2)

// One line, no pipe that would end the cell, and not longer than a column should be: a generated
// prompt is hundreds of tokens.
export function markdownCell(text: string, max = PROMPT_CHARS): string {
  const one = text.replace(/\s+/g, ' ').trim()
  const cut = one.length > max ? `${one.slice(0, max - 3).trimEnd()}...` : one
  return cut.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
}

export function benchmarkTable(results: BenchmarkRow[]): string {
  const row = (cells: string[]): string => `| ${cells.join(' | ')} |`
  return [
    row(HEADS),
    row(ALIGN),
    ...results.map(r => row([
      markdownCell(r.prompt), r.kind, String(r.promptTokens ?? '-'), String(r.promptTps ?? '-'),
      seconds(r.ttftMs), String(r.tokensPredicted), String(r.genTps), seconds(r.totalMs)
    ]))
  ].join('\n')
}

export interface BenchmarkDocInfo {
  template?: string
  ranAt?: number
  conditions?: string
  error?: string | null
}

// What the saved file holds: the table under a title that says which Template and when.
export function benchmarkDocument(results: BenchmarkRow[], info: BenchmarkDocInfo = {}): string {
  const lines: string[] = [`# Benchmark${info.template ? `: ${info.template}` : ''}`, '']
  if (info.ranAt) lines.push(`Run on ${new Date(info.ranAt).toISOString().replace('T', ' ').slice(0, 16)} UTC.`, '')
  lines.push(benchmarkTable(results), '')
  if (info.error) lines.push(`Stopped early: ${info.error}`, '')
  if (info.conditions) lines.push(info.conditions, '')
  return lines.join('\n')
}

// A file name for the save dialog: the Template and the day, with nothing a file system dislikes.
export function benchmarkFileName(template: string | undefined, ranAt: number | undefined): string {
  const safe = (template ?? 'benchmark').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '') || 'benchmark'
  const day = new Date(ranAt ?? Date.now()).toISOString().slice(0, 10)
  return `${safe} benchmark ${day}.md`
}
