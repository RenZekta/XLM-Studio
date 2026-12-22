import React from 'react'
import type { BenchmarkRecord } from '../../../shared/types'

const sec = (ms: number) => (ms / 1000).toFixed(2)

// Fixed layout: the prompt column takes what the numbers leave and is cut with an ellipsis,
// so the table fits the window and never needs scrolling sideways.
const NUM_COLS = [
  { key: 'run', head: 'Run', width: 52 },
  { key: 'read', head: 'Read (tok)', width: 58 },
  { key: 'readTps', head: 'Read (t/s)', width: 62 },
  { key: 'first', head: 'First token (s)', width: 66 },
  { key: 'written', head: 'Written (tok)', width: 66 },
  { key: 'writeTps', head: 'Write (t/s)', width: 62 },
  { key: 'total', head: 'Total (s)', width: 56 }
] as const

const cell: React.CSSProperties = { padding: '6px 6px', textAlign: 'right' }

export default function BenchmarkTable({ results }: { results: BenchmarkRecord['results'] }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 460, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <colgroup>
          <col />
          {NUM_COLS.map(c => <col key={c.key} style={{ width: c.width }} />)}
        </colgroup>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--border)' }}>
            <th style={{ ...cell, textAlign: 'left' }}>Prompt</th>
            {NUM_COLS.map(c => <th key={c.key} style={{ ...cell, textAlign: c.key === 'run' ? 'left' : 'right', fontWeight: 600 }}>{c.head}</th>)}
          </tr>
        </thead>
        <tbody>
          {results.map((r, i) => (
            <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
              <td className="mono" style={{ ...cell, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.prompt}>{r.prompt}</td>
              <td style={{ ...cell, textAlign: 'left' }}>{r.kind}</td>
              <td style={cell}>{r.promptTokens ?? '-'}</td>
              <td style={cell}>{r.promptTps ?? '-'}</td>
              <td style={cell}>{sec(r.ttftMs)}</td>
              <td style={cell}>{r.tokensPredicted}</td>
              <td style={cell}>{r.genTps}</td>
              <td style={cell}>{sec(r.totalMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
