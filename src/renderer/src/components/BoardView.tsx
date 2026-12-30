import React, { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { AgentBoardEntry } from '../../../shared/agentMessages'

// The agents' message board, from the router's own record. Message text stays in the main process
// until a row is opened.

const keyOf = (r: AgentBoardEntry) => `${r.id}>${r.to ?? ''}`
const cell: React.CSSProperties = { padding: '6px 10px', textAlign: 'left', verticalAlign: 'top', borderBottom: '1px solid var(--border)' }

export default function BoardView() {
  const [rows, setRows] = useState<AgentBoardEntry[] | null>(null)
  const [onlyQuarantined, setOnlyQuarantined] = useState(false)
  const [open, setOpen] = useState<Record<string, string>>({})

  const load = () => { void window.api?.getAgentBoard?.().then(setRows) }
  // Runs again each time the tab is shown: a hidden view's effects are paused.
  useEffect(() => {
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])

  const toggle = async (r: AgentBoardEntry) => {
    const k = keyOf(r)
    if (k in open) { const { [k]: _, ...rest } = open; setOpen(rest); return }
    const text = await window.api.getAgentMessageText(r.id, r.to)
    setOpen(o => ({ ...o, [k]: text }))
  }

  const shown = (rows ?? []).filter(r => !onlyQuarantined || r.quarantined)
  return (
    <div style={{ padding: 24, color: 'var(--text)' }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Board</h1>
          <p className="page-subtitle">Messages between agents, subscriptions and other machines, newest first</p>
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={onlyQuarantined} onChange={e => setOnlyQuarantined(e.target.checked)} />
            Quarantined only
          </label>
          <button className="btn btn-ghost btn-sm" onClick={load}><RefreshCw size={14} /> Refresh</button>
        </div>
      </div>
      {rows && shown.length === 0 && (
        <p style={{ color: 'var(--text-secondary)' }}>{onlyQuarantined ? 'Nothing is quarantined.' : 'No messages yet. Agents get an address with the ac-register tool.'}</p>
      )}
      {shown.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>{['Time', 'From', 'To', 'Detail', ''].map((h, i) => <th key={i} style={{ ...cell, color: 'var(--text-secondary)' }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map(r => (
                <React.Fragment key={keyOf(r)}>
                  <tr>
                    <td style={{ ...cell, whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleString()}</td>
                    <td style={{ ...cell, wordBreak: 'break-all' }}>{r.from}</td>
                    <td style={cell}>{r.to ?? '-'}</td>
                    <td style={cell}>
                      {r.quarantined && <strong style={{ color: 'var(--danger)', marginRight: 6 }}>Quarantined</strong>}
                      {r.detail}
                    </td>
                    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="btn btn-ghost btn-sm" onClick={() => void toggle(r)}>{keyOf(r) in open ? 'Hide text' : 'Show text'}</button>
                    </td>
                  </tr>
                  {keyOf(r) in open && (
                    <tr>
                      <td colSpan={5} style={{ ...cell, whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: 'var(--surface)' }}>{open[keyOf(r)]}</td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
