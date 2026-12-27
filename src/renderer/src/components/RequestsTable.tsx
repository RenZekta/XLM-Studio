import React from 'react'
import type { PerfRequest } from '../../../shared/requestMeter'

// Monitoring: what the reverse proxy saw of each request of the selected sessions.

const SHOWN = 100

export interface RequestSession { id: string; label: string; requests: PerfRequest[] }

const count = (n: number | null) => (n === null ? '-' : n.toLocaleString())
const speed = (r: PerfRequest, v: number | null) => (v === null ? '-' : `${r.exact ? '' : '~'}${v.toLocaleString()}`)
const seconds = (ms: number | null) => (ms === null ? '-' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

const ROUTE: Partial<Record<PerfRequest['via'], string>> = {
  match: 'matched by name',
  running: 'went to the running model',
  main: 'started the Main Template',
  handover: 'kept on the model the agent switched to',
  chat: 'Open Chat'
}

function outcome(r: PerfRequest, live: boolean): { text: string; color?: string } {
  if ((r.status ?? 0) >= 400) return { text: `Error ${r.status}`, color: 'var(--danger)' }
  if (r.aborted) return { text: 'Cancelled', color: 'var(--warning)' }
  if (r.done) return { text: 'Done' }
  return live ? { text: 'Running', color: 'var(--success)' } : { text: 'Cut off', color: 'var(--warning)' }
}

export function summarize(requests: PerfRequest[]) {
  const done = requests.filter(r => r.done)
  const sum = (list: PerfRequest[], of: (r: PerfRequest) => number | null) => list.reduce((n, r) => n + (of(r) ?? 0), 0)
  const reporting = done.filter(r => r.cachedTokens !== null && r.promptTokens !== null)
  const timed = done.filter(r => r.genTps !== null && r.outputTokens !== null)
  const spent = sum(timed, r => r.outputTokens! / r.genTps!)
  const reportedPrompt = sum(reporting, r => r.promptTokens)
  const waited = done.filter(r => r.ttftMs !== null)
  return {
    total: requests.length,
    prompt: sum(done, r => r.promptTokens),
    reusedPercent: reportedPrompt ? Math.round(sum(reporting, r => r.cachedTokens) * 100 / reportedPrompt) : null,
    output: sum(done, r => r.outputTokens),
    decode: spent ? Math.round(sum(timed, r => r.outputTokens) / spent * 10) / 10 : null,
    ttftMs: waited.length ? sum(waited, r => r.ttftMs) / waited.length : null
  }
}

function Note({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{children}</div>
}

export default function RequestsTable({ sessions, liveIds }: { sessions: RequestSession[]; liveIds: Set<string> }) {
  const rows = sessions
    .flatMap(s => s.requests.map(r => ({ r, session: s })))
    .sort((a, b) => b.r.startedAt - a.r.startedAt)
  if (rows.length === 0) return null
  const totals = summarize(rows.map(x => x.r))
  const several = sessions.length > 1
  const cell: React.CSSProperties = { padding: '6px 10px', textAlign: 'right', verticalAlign: 'top', whiteSpace: 'nowrap', borderTop: '1px solid var(--border)' }
  const left: React.CSSProperties = { ...cell, textAlign: 'left' }
  const head: React.CSSProperties = { ...cell, borderTop: 'none', color: 'var(--text-muted)', fontWeight: 600, fontSize: 11 }
  const figures: [string, string][] = [
    ['Requests', totals.total.toLocaleString()],
    ['Prompt tokens', totals.prompt.toLocaleString()],
    ['Reused from cache', totals.reusedPercent === null ? '-' : `${totals.reusedPercent}%`],
    ['Output tokens', totals.output.toLocaleString()],
    ['Average decode', totals.decode === null ? '-' : `${totals.decode} t/s`],
    ['Average first token', seconds(totals.ttftMs)]
  ]

  return (
    <div className="settings-section">
      <div className="settings-section-title">Requests</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 28px', marginBottom: 14 }}>
        {figures.map(([label, value]) => (
          <div key={label}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{label}</div>
            <div style={{ fontSize: 18, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
          </div>
        ))}
      </div>
      <div style={{ overflowX: 'auto', maxHeight: 360, overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>
              <th style={{ ...head, textAlign: 'left' }}>Started</th>
              {several && <th style={{ ...head, textAlign: 'left' }}>Session</th>}
              <th style={{ ...head, textAlign: 'left' }}>Asked for</th>
              <th style={head}>Prompt tokens</th>
              <th style={head}>Output tokens</th>
              <th style={head}>Prefill t/s</th>
              <th style={head}>Decode t/s</th>
              <th style={head}>First token</th>
              <th style={head}>Total</th>
              <th style={{ ...head, textAlign: 'left' }}>Result</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, SHOWN).map(({ r, session }) => {
              const result = outcome(r, liveIds.has(session.id))
              return (
                <tr key={r.id}>
                  <td style={left}>{new Date(r.startedAt).toLocaleTimeString()}</td>
                  {several && <td style={left}>{session.label}</td>}
                  <td style={{ ...left, whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 220 }} title={r.endpoint}>
                    {r.model ?? (r.via === 'chat' ? 'Chat message' : 'No model named')}
                    {ROUTE[r.via] && <Note>{ROUTE[r.via]}</Note>}
                  </td>
                  <td style={cell}>{count(r.promptTokens)}{!!r.cachedTokens && <Note>{r.cachedTokens.toLocaleString()} reused</Note>}</td>
                  <td style={cell}>{count(r.outputTokens)}{!!r.draftTokens && <Note>{Math.round((r.draftAccepted ?? 0) * 100 / r.draftTokens)}% of draft accepted</Note>}</td>
                  <td style={cell}>{speed(r, r.prefillTps)}</td>
                  <td style={cell}>{speed(r, r.genTps)}</td>
                  <td style={cell}>{seconds(r.ttftMs)}</td>
                  <td style={cell}>{r.done ? seconds(r.durationMs) : '-'}{r.waitMs >= 1000 && <Note>after {seconds(r.waitMs)} loading</Note>}</td>
                  <td style={{ ...left, color: result.color }}>{result.text}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {rows.length > SHOWN && <Note>The newest {SHOWN} are listed. Exporting the session keeps all of them.</Note>}
    </div>
  )
}
