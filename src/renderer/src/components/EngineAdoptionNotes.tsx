import React, { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, ScanSearch } from 'lucide-react'
import type { EngineAdoption } from '../../../shared/types'

// Engines put into the engines folder by hand are moved into place by the app on
// its own; this says what it did and what it left alone, and can look again now.
export default function EngineAdoptionNotes({ refreshKey }: { refreshKey: unknown }) {
  const [notes, setNotes] = useState<EngineAdoption | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { window.api.getEngineAdoption().then(setNotes).catch(() => {}) }, [refreshKey])

  const scan = useCallback(async () => {
    setBusy(true)
    try { setNotes({ ...(await window.api.scanEngines()) }) } finally { setBusy(false) }
  }, [])

  const none = !notes || (notes.adopted.length === 0 && notes.conflicts.length === 0 && notes.unchecked.length === 0 && !(notes.identical?.length))
  const line: React.CSSProperties = { fontSize: 12, lineHeight: 1.6, display: 'flex', gap: 6, alignItems: 'flex-start' }

  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          An engine you put into an engines folder is checked and moved into place inside that folder automatically.
        </span>
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={scan}><ScanSearch size={13} /> Look now</button>
      </div>
      {!none && notes && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {(notes.identical ?? []).map(d => (
            <div key={d.kept} style={{ ...line, color: 'var(--warning, #d9a441)' }}>
              <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 3 }} />
              <span><b>{d.label}</b> is installed more than once with identical files. Only <code>{d.kept}</code> is listed; delete the other{d.hidden.length > 1 ? 's' : ''}: {d.hidden.map(h => <code key={h} style={{ marginRight: 6 }}>{h}</code>)}</span>
            </div>
          ))}
          {notes.conflicts.map(c => (
            <div key={c.from} style={{ ...line, color: 'var(--warning, #d9a441)' }}>
              <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 3 }} />
              <span><b>{c.label}</b> in <code>{c.from}</code> is already installed at <code>{c.existing}</code>. The folder was left where it is; delete one of the two.</span>
            </div>
          ))}
          {notes.unchecked.map(u => (
            <div key={u.from} style={{ ...line, color: 'var(--text-secondary)' }}>
              <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 3 }} />
              <span><code>{u.from}</code>: {u.reason}</span>
            </div>
          ))}
          {notes.adopted.map(a => (
            <div key={a.to} style={{ ...line, color: 'var(--text-secondary)' }}>
              <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 3 }} />
              <span>Moved <code>{a.from}</code> to <code>{a.to}</code> as <b>{a.label}</b>.</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
