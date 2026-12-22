import React, { useState } from 'react'
import { Copy, Check, FileDown } from 'lucide-react'
import { benchmarkDocument, benchmarkFileName, benchmarkTable, type BenchmarkRow } from '../../../shared/benchmarkMarkdown'

// Two buttons under a benchmark table: the table as Markdown on the clipboard, and the same as a .md file
// (which is also put on the clipboard, so Ctrl+V in a file manager or a chat pastes the file).
export default function BenchmarkExport({ results, template, ranAt, conditions, error }: {
  results: BenchmarkRow[]
  template?: string
  ranAt?: number
  conditions?: string
  error?: string | null
}) {
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null)
  if (results.length === 0) return null

  async function copy() {
    try {
      await navigator.clipboard.writeText(benchmarkTable(results))
      setNote({ text: 'The table is copied as Markdown.' })
    } catch (err) {
      setNote({ text: `Could not copy: ${(err as Error).message}`, bad: true })
    }
  }

  async function save() {
    const res = await window.api.saveBenchmarkMarkdown(benchmarkDocument(results, { template, ranAt, conditions, error }), benchmarkFileName(template, ranAt))
    if (res.cancelled) return
    if (!res.success) { setNote({ text: res.error ?? 'The file was not saved.', bad: true }); return }
    setNote(res.copied
      ? { text: `Saved to ${res.path}. The file is on the clipboard: Ctrl+V pastes it.` }
      : { text: `Saved to ${res.path}. It could not be put on the clipboard${res.copyError ? ` (${res.copyError})` : ''}.`, bad: true })
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy()} title="Copy the table as Markdown">
        <Copy size={13} /> Copy as Markdown
      </button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void save()} title="Save as a .md file, and copy the file so Ctrl+V pastes it">
        <FileDown size={13} /> Save as .md
      </button>
      {note && (
        <span className="form-hint" style={{ margin: 0, color: note.bad ? 'var(--danger, #d9534f)' : undefined, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {!note.bad && <Check size={12} />}{note.text}
        </span>
      )}
    </div>
  )
}
