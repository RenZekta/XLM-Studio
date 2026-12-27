import { runOnLabel, type RunOn } from '../../../shared/runOn'
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useStore } from '../store/useStore'
import { useOutsideClick } from '../hooks/useOutsideClick'
import SegmentedToggle from './SegmentedToggle'
import ChartHoverLayer, { HoverSeries, HoverLine } from './ChartHoverLayer'
import ChartViewControl, { ChartView } from './ChartViewControl'
import RequestsTable from './RequestsTable'
import type { PerfRequest } from '../../../shared/requestMeter'
import { logTicks, niceTicks, TIME_STEPS } from '../utils/chartHover'
import {
  Activity, ChevronDown, ChevronUp, Download, Upload, Maximize2, X, GitCompare
} from 'lucide-react'
import {
  ResponsiveContainer, ComposedChart, Line, XAxis, YAxis, CartesianGrid, Legend
} from 'recharts'

// Monitoring tab. Tracks generation speed and prefill (prompt-
// processing) speed for every running template by polling llama-server's
// own /metrics endpoint from the main process (see src/main/perfMonitor.ts
// for the full rationale). Behind the reverse proxy each request is measured
// as well and listed. This component is the live/historical viewer +
// export/import/comparison UI on top of that data.

interface GenPoint { ts: number; contextTokens: number; genTps: number }
interface PrefillPoint { ts: number; promptSize: number; promptTps: number; cached: boolean; cachedTokens?: number }
interface SessionData {
  id: string
  templateId: string
  templateNameSnapshot: string
  startedAt: number
  endedAt: number | null
  genPoints: GenPoint[]
  prefillPoints: PrefillPoint[]
  requests?: PerfRequest[]
}
interface ActiveSessionSummary { sessionId: string; templateId: string; templateName: string; startedAt: number }
interface HistorySessionSummary { id: string; templateId: string; templateNameSnapshot: string; startedAt: number; endedAt: number | null; runOn?: RunOn }

// A "selection key" uniquely identifies either a live active session (by
// templateId, since that's what the backend keys live polling on) or an
// archived history session (by its persisted session id).
type SelKey = { kind: 'active'; templateId: string } | { kind: 'history'; sessionId: string }
function keyId(k: SelKey) { return k.kind === 'active' ? `active:${k.templateId}` : `history:${k.sessionId}` }

// Distinct colors for comparing multiple sessions at once — chosen to be
// visually separable at a glance, cycling if there are more sessions than colors.
const SERIES_COLORS = ['#3b82f6', '#f59e0b', '#10b981', '#ef4444', '#a855f7', '#06b6d4', '#ec4899', '#84cc16']

function fmtTime(ts: number) {
  return new Date(ts).toLocaleString()
}
function fmtDuration(startedAt: number, endedAt: number | null) {
  const end = endedAt ?? Date.now()
  const s = Math.max(0, Math.round((end - startedAt) / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${sec}s`
  return `${sec}s`
}

// Elapsed seconds as m:ss, or h:mm:ss from one hour up.
function fmtElapsed(sec: number) {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`
}
function fmtTps(v: number) {
  return String(Math.round(v * 100) / 100)
}

// X axis of both charts: the size the speed is measured against, or the time
// since the session started.
type XMode = 'context' | 'time'

// Width shared by the Active Sessions and Session History buttons/menus.
const DROPDOWN_WIDTH = 280

export default function MonitoringView() {
  const { modelDefaults, setModelDefaults } = useStore()

  const [activeSessions, setActiveSessions] = useState<ActiveSessionSummary[]>([])
  const [history, setHistory] = useState<HistorySessionSummary[]>([])
  const [selected, setSelected] = useState<SelKey[]>([])
  const [compareMode, setCompareMode] = useState(false)
  const [xMode, setXMode] = useState<XMode>('context')
  const [activeDropdownOpen, setActiveDropdownOpen] = useState(false)
  const [historyDropdownOpen, setHistoryDropdownOpen] = useState(false)
  const [dataCache, setDataCache] = useState<Record<string, SessionData>>({})
  const [fullscreenChart, setFullscreenChart] = useState<'ts' | 'prefill' | null>(null)
  const [maxSessionsDraft, setMaxSessionsDraft] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const hasAutoSelectedRef = useRef(false)

  // The two dropdown menus are independent and can be open together (e.g. to
  // compare sessions from both lists). They close only when the user clicks
  // outside the whole controls row; the other dropdown, the Compare toggle and
  // the import/export buttons are all inside it, so using them leaves the
  // menus open.
  const controlsRowRef = useRef<HTMLDivElement>(null)
  useOutsideClick(controlsRowRef, activeDropdownOpen, () => setActiveDropdownOpen(false))
  useOutsideClick(controlsRowRef, historyDropdownOpen, () => setHistoryDropdownOpen(false))

  const refreshActive = useCallback(async () => {
    const list = await window.api?.perfGetActiveSessions?.() || []
    setActiveSessions(list)
    return list
  }, [])
  const refreshHistory = useCallback(async () => {
    const list = await window.api?.perfGetSessionHistory?.() || []
    setHistory(list)
    return list
  }, [])

  const loadSessionData = useCallback(async (k: SelKey) => {
    const id = keyId(k)
    let data: SessionData | null = null
    if (k.kind === 'active') data = await window.api?.perfGetActiveSessionData?.(k.templateId)
    else data = await window.api?.perfGetSessionData?.(k.sessionId)
    if (data) setDataCache(prev => ({ ...prev, [id]: data as SessionData }))
  }, [])

  // Initial load + auto-select behavior:
  //  - Active sessions: "Auto-switches to the last opened session."
  //  - Session History: "Upon opening the first time... show saved data from
  //    the last session if there is one, otherwise say 'No session data
  //    recorded yet.'" — only used as a fallback when nothing is running.
  useEffect(() => {
    (async () => {
      const [act, hist] = await Promise.all([refreshActive(), refreshHistory()])
      if (!hasAutoSelectedRef.current) {
        hasAutoSelectedRef.current = true
        if (act.length > 0) {
          const latest = [...act].sort((a, b) => b.startedAt - a.startedAt)[0]
          const k: SelKey = { kind: 'active', templateId: latest.templateId }
          setSelected([k])
          loadSessionData(k)
        } else if (hist.length > 0) {
          const latest = [...hist].sort((a, b) => b.startedAt - a.startedAt)[0]
          const k: SelKey = { kind: 'history', sessionId: latest.id }
          setSelected([k])
          loadSessionData(k)
        }
      }
    })()
  }, [refreshActive, refreshHistory, loadSessionData])

  // Live updates: new data points streamed in for whichever active
  // session(s) are currently selected.
  useEffect(() => {
    window.api?.onPerfDataPoint?.(({ templateId, type, point }) => {
      const id = keyId({ kind: 'active', templateId })
      setDataCache(prev => {
        const existing = prev[id]
        if (!existing) return prev  // not currently viewing this session
        const updated: SessionData = { ...existing }
        if (type === 'gen') updated.genPoints = [...existing.genPoints, point]
        else updated.prefillPoints = [...existing.prefillPoints, point]
        return { ...prev, [id]: updated }
      })
    })
    window.api?.onPerfRequest?.(({ templateId, sessionId, request }) => {
      setDataCache(prev => {
        // Found by session: it may be open from the history list after its model stopped.
        const id = Object.keys(prev).find(k => prev[k].id === sessionId) ?? keyId({ kind: 'active', templateId })
        const existing = prev[id]
        if (!existing || existing.id !== sessionId) return prev
        const requests = [...(existing.requests ?? [])]
        const at = requests.findIndex(r => r.id === request.id)
        if (at >= 0) requests[at] = request
        else requests.push(request)
        return { ...prev, [id]: { ...existing, requests } }
      })
    })
    window.api?.onPerfSessionStarted?.(async ({ templateId }) => {
      const list = await refreshActive()
      // "Auto-switches to the last opened session" — a NEW session starting
      // is, by definition, the most recently opened one.
      const k: SelKey = { kind: 'active', templateId }
      setSelected(compareMode ? (prev => [...prev]) as any : [k])
      if (!compareMode) loadSessionData(k)
      void list
    })
    window.api?.onPerfSessionEnded?.(async () => {
      await refreshActive()
      await refreshHistory()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareMode, refreshActive, refreshHistory, loadSessionData])

  function toggleSelect(k: SelKey) {
    const id = keyId(k)
    if (compareMode) {
      setSelected(prev => {
        const exists = prev.some(s => keyId(s) === id)
        const next = exists ? prev.filter(s => keyId(s) !== id) : [...prev, k]
        return next
      })
      if (!dataCache[id]) loadSessionData(k)
    } else {
      setSelected([k])
      loadSessionData(k)
      setActiveDropdownOpen(false)
      setHistoryDropdownOpen(false)
    }
  }

  const selectedSessions = useMemo(() => {
    return selected
      .map(k => ({ key: k, data: dataCache[keyId(k)] }))
      .filter(s => !!s.data) as { key: SelKey; data: SessionData }[]
  }, [selected, dataCache])

  async function handleExport(k: SelKey) {
    if (k.kind === 'active') {
      // Active sessions export via their live data (already the freshest
      // copy); the backend export handler works off persisted session ids,
      // so for an in-progress session we ask the user to stop it first —
      // simplest correct behavior without a separate "export in-flight" path.
      const id = keyId(k)
      const data = dataCache[id]
      if (!data) return
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(data.templateNameSnapshot || 'session').replace(/[^\w.-]+/g, '_')}-${new Date(data.startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
      a.click()
      URL.revokeObjectURL(url)
      return
    }
    await window.api?.perfExportSession?.(k.sessionId)
  }
  async function handleExportAllActive() {
    await window.api?.perfExportAllActive?.()
  }
  async function handleImport() {
    setImportBusy(true)
    try {
      const res = await window.api?.perfImportSession?.()
      if (res?.success) await refreshHistory()
    } finally {
      setImportBusy(false)
    }
  }

  const noDataAtAll = activeSessions.length === 0 && history.length === 0

  return (
    <div className="max-w-6xl">
      <div className="page-header">
        <div>
          <h1 className="page-title">Monitoring</h1>
          <p className="page-subtitle">Real-time and historical performance for your running and past sessions.</p>
        </div>
      </div>

      {/* ----- Controls row: Active Sessions / Session History / Compare / Export-Import ----- */}
      <div className="settings-section">
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <div ref={controlsRowRef} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', width: '100%' }}>
            {/* Both dropdown wrappers share one fixed width and each menu is
                exactly as wide as its own button (left: 0 + right: 0), so a
                menu can never extend under its neighbour. */}
            {/* Active Sessions dropdown */}
            <div style={{ position: 'relative', width: DROPDOWN_WIDTH, maxWidth: '100%' }}>
              <button className="btn btn-secondary" style={{ width: '100%', justifyContent: 'space-between' }} onClick={() => setActiveDropdownOpen(v => !v)}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Activity size={14} /> Active Sessions ({activeSessions.length})</span>
                {activeDropdownOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              {activeDropdownOpen && (
                <div className="dropdown-panel" style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, zIndex: 50, maxHeight: 280, overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-md)' }}>
                  {activeSessions.length === 0 && <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>No models are currently running.</div>}
                  {activeSessions.map(s => {
                    const k: SelKey = { kind: 'active', templateId: s.templateId }
                    const isSel = selected.some(x => keyId(x) === keyId(k))
                    return (
                      <div key={s.templateId} onClick={() => toggleSelect(k)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', cursor: 'pointer', background: isSel ? 'var(--surface-2, rgba(59,130,246,.1))' : undefined }}>
                        {compareMode && <input type="checkbox" checked={isSel} readOnly />}
                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)', flexShrink: 0 }} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.templateName}</div>
                          <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>Running {fmtDuration(s.startedAt, null)}</div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Session History dropdown */}
            <div style={{ position: 'relative', width: DROPDOWN_WIDTH, maxWidth: '100%' }}>
              <button className="btn btn-secondary" style={{ width: '100%', justifyContent: 'space-between' }} onClick={() => setHistoryDropdownOpen(v => !v)}>
                <span>Session History ({history.length})</span>
                {historyDropdownOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              {historyDropdownOpen && (
                <div className="dropdown-panel" style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, zIndex: 50, maxHeight: 320, overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-md)' }}>
                  {history.length === 0 && <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>No session data recorded yet.</div>}
                  {history.map(s => {
                    const k: SelKey = { kind: 'history', sessionId: s.id }
                    const isSel = selected.some(x => keyId(x) === keyId(k))
                    return (
                      <div key={s.id} onClick={() => toggleSelect(k)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', cursor: 'pointer', background: isSel ? 'var(--surface-2, rgba(59,130,246,.1))' : undefined }}>
                        {compareMode && <input type="checkbox" checked={isSel} readOnly />}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.templateNameSnapshot}</div>
                          <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{fmtTime(s.startedAt)} · {fmtDuration(s.startedAt, s.endedAt)}</div>
                          {s.runOn && <div style={{ fontSize: 10, color: 'var(--text-muted)' }} title={runOnLabel(s.runOn)}>{s.runOn.os.split(' ')[0]} · {s.runOn.engine}</div>}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Compare toggle */}
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer', marginLeft: 4 }}>
              <input type="checkbox" checked={compareMode} onChange={(e) => {
                setCompareMode(e.target.checked)
                if (!e.target.checked && selected.length > 1) setSelected(selected.slice(0, 1))
              }} />
              <GitCompare size={13} /> Compare multiple sessions
            </label>

            <SegmentedToggle
              label="Speed vs:"
              options={[{ value: 'context', label: 'Context' }, { value: 'time', label: 'Time' }]}
              value={xMode}
              onChange={setXMode}
            />

            <div style={{ flex: 1 }} />

            {/* Export / Import / Export all */}
            {/* Icon convention: a down-arrow ("Download") reads as "bring
                something INTO the app" (import), an up-arrow ("Upload")
                reads as "send something OUT" (export). */}
            <button className="btn btn-ghost btn-icon" title="Import a session" disabled={importBusy} onClick={handleImport}>
              <Download size={14} />
            </button>
            <button className="btn btn-ghost btn-icon" title="Export selected session" disabled={selected.length !== 1} onClick={() => selected[0] && handleExport(selected[0])}>
              <Upload size={14} />
            </button>
            <button className="btn btn-secondary" title="Export all active sessions" disabled={activeSessions.length === 0} onClick={handleExportAllActive}>
              Export all
            </button>
          </div>

          {/* Save last X sessions */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)' }}>
            Save last
            <input
              type="text"
              inputMode="numeric"
              className="form-input"
              style={{ width: 60, textAlign: 'center' }}
              value={maxSessionsDraft ?? String(modelDefaults.perfMaxSessions ?? 20)}
              onChange={(e) => setMaxSessionsDraft(e.target.value.replace(/[^\d]/g, ''))}
              onBlur={async () => {
                const n = parseInt(maxSessionsDraft ?? '', 10)
                if (!isNaN(n) && n >= 1) {
                  const d = { ...modelDefaults, perfMaxSessions: Math.min(500, n) }
                  setModelDefaults(d)
                  try { await window.api?.setModelDefaults?.(d) } catch {}
                  try { await window.api?.perfSetMaxSessions?.(d.perfMaxSessions!) } catch {}
                  await refreshHistory()
                }
                setMaxSessionsDraft(null)
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
            />
            sessions in Session History — oldest are deleted automatically once this is exceeded.
          </div>

          {compareMode && selectedSessions.length > 0 && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {selectedSessions.map((s, i) => (
                <div key={keyId(s.key)} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                  {s.data.templateNameSnapshot}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {noDataAtAll ? (
        <div className="settings-section">
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
            No session data recorded yet. Run a model to start tracking performance.
          </div>
        </div>
      ) : selectedSessions.length === 0 ? (
        <div className="settings-section">
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
            Select an active session or a session from history above to view its performance.
          </div>
        </div>
      ) : (
        <>
          <TsChart sessions={selectedSessions} xMode={xMode} onFullscreen={() => setFullscreenChart('ts')} />
          <PrefillChart sessions={selectedSessions} xMode={xMode} onFullscreen={() => setFullscreenChart('prefill')} />
          <RequestsTable
            sessions={selectedSessions.map(s => ({ id: s.data.id, label: s.data.templateNameSnapshot, requests: s.data.requests ?? [] }))}
            liveIds={new Set(activeSessions.map(s => s.sessionId))}
          />
        </>
      )}

      {fullscreenChart && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', zIndex: 1000, display: 'flex', flexDirection: 'column', padding: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12, flexShrink: 0 }}>
            <button className="btn btn-ghost btn-icon" onClick={() => setFullscreenChart(null)}><X size={18} /></button>
          </div>
          {/* ResponsiveContainer needs every ancestor to have a DEFINITE
              (non-percentage) height for percentages to resolve, and
              .settings-section (TsChart/PrefillChart's own root wrapper)
              doesn't set one — a chain of height:'100%' divs would silently
              collapse to a 0-height chart. Pass a concrete pixel height down
              explicitly instead, computed from the viewport. */}
          <div style={{ flex: 1, minHeight: 0 }}>
            {fullscreenChart === 'ts'
              ? <TsChart sessions={selectedSessions} xMode={xMode} fullscreen heightPx={window.innerHeight - 140} />
              : <PrefillChart sessions={selectedSessions} xMode={xMode} fullscreen heightPx={window.innerHeight - 140} />}
          </div>
        </div>
      )}
    </div>
  )
}

type ChartSession = { key: SelKey; data: SessionData }
interface ChartProps {
  sessions: ChartSession[]
  xMode: XMode
  onFullscreen?: () => void
  fullscreen?: boolean
  heightPx?: number
}

// Seconds since the session started, so runs recorded at different times
// line up on one time axis.
function elapsedSec(p: { ts: number }, s: ChartSession) {
  return Math.max(0, (p.ts - s.data.startedAt) / 1000)
}

// Right side of a chart's title row: the fullscreen button, or in fullscreen
// the zoom controls hint and a reset button once the view has been changed.
function ChartTitleActions({ fullscreen, onFullscreen, view, onReset }: {
  fullscreen?: boolean; onFullscreen?: () => void; view: ChartView | null; onReset: () => void
}) {
  if (!fullscreen) {
    return onFullscreen
      ? <button className="btn btn-ghost btn-icon" title="Fullscreen" onClick={onFullscreen}><Maximize2 size={14} /></button>
      : null
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 400, fontSize: 11, color: 'var(--text-muted)' }}>
      <span>Scroll: zoom. Ctrl+scroll: stretch horizontally. Drag: pan. Double-click: reset.</span>
      {view && <button className="btn btn-ghost" style={{ fontSize: 11, padding: '2px 8px' }} onClick={onReset}>Reset view</button>}
    </div>
  )
}

// Sizes the chart and provides the HTML layer that hover windows are
// rendered into.
function HoverChartFrame({ heightPx, children }: { heightPx?: number; children: (windowRoot: HTMLElement | null) => React.ReactNode }) {
  const [windowRoot, setWindowRoot] = useState<HTMLDivElement | null>(null)
  return (
    <div style={{ position: 'relative', width: '100%', height: heightPx ?? 320 }}>
      {children(windowRoot)}
      <div ref={setWindowRoot} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 5 }} />
    </div>
  )
}

// ----- Decode chart: X = context size (tokens) or time, Y = decode speed (t/s) -----
function TsChart({ sessions, xMode, onFullscreen, fullscreen, heightPx }: ChartProps) {
  const timeMode = xMode === 'time'
  const [view, setView] = useState<ChartView | null>(null)
  const [dragging, setDragging] = useState(false)
  useEffect(() => setView(null), [timeMode])
  // Points are sorted by X so the line is a proper left-to-right curve: a
  // later point with a smaller context size than an earlier one (a shorter
  // follow-up prompt, say) would otherwise make it double back.
  const series: HoverSeries<GenPoint>[] = sessions.map((s, i) => ({
    id: keyId(s.key),
    label: s.data.templateNameSnapshot,
    color: SERIES_COLORS[i % SERIES_COLORS.length],
    points: s.data.genPoints
      .map(p => ({ x: timeMode ? elapsedSec(p, s) : p.contextTokens, y: p.genTps, data: p }))
      .sort((a, b) => a.x - b.x)
  }))

  const describe = (ser: HoverSeries<GenPoint>, smp: { x: number; y: number; approx: boolean; point: { data: GenPoint } | null }) => {
    const lines: HoverLine[] = [{ text: ser.label, bold: true }]
    if (timeMode) {
      lines.push({ text: `Time: ${fmtElapsed(smp.x)}` })
      if (smp.point) lines.push({ text: `Context: ${smp.point.data.contextTokens.toLocaleString()} tok` })
    } else {
      lines.push({ text: `Context: ${smp.x.toLocaleString()} tok` })
    }
    lines.push({ text: `${smp.approx ? 'Decode (approx.)' : 'Decode'}: ${fmtTps(smp.y)} t/s` })
    return lines
  }

  return (
    <div className="settings-section">
      <div className="settings-section-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span>Decode Speed vs {timeMode ? 'Time' : 'Context Size'}</span>
        <ChartTitleActions fullscreen={fullscreen} onFullscreen={onFullscreen} view={view} onReset={() => setView(null)} />
      </div>
      <HoverChartFrame heightPx={heightPx}>
        {(windowRoot) => (
          <ResponsiveContainer>
            <ComposedChart accessibilityLayer={false} margin={{ top: 10, right: 20, bottom: 10, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis
                type="number" dataKey="x" domain={view ? view.x : [0, 'auto']} allowDataOverflow={!!view}
                name={timeMode ? 'Time' : 'Context size'}
                ticks={view ? niceTicks(view.x[0], view.x[1], 7, timeMode ? TIME_STEPS : undefined) : undefined}
                unit={timeMode ? undefined : ' tok'}
                tickFormatter={timeMode ? fmtElapsed : undefined}
                allowDecimals={!timeMode}
                stroke="var(--text-muted)" tick={{ fontSize: 11 }}
              />
              <YAxis type="number" dataKey="y" name="Decode speed" unit=" t/s" domain={view ? view.y : [0, 'auto']} ticks={view ? niceTicks(view.y[0], view.y[1]) : undefined} allowDataOverflow={!!view} stroke="var(--text-muted)" tick={{ fontSize: 11 }} />
              {sessions.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {series.map(s => (
                <Line
                  key={s.id}
                  type="linear"
                  name={s.label}
                  data={s.points}
                  dataKey="y"
                  stroke={s.color}
                  strokeWidth={2}
                  dot={{ r: 3, fill: s.color, strokeWidth: 0 }}
                  activeDot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
              {fullscreen && <ChartViewControl view={view} onView={setView} onDragging={setDragging} />}
              <ChartHoverLayer<GenPoint, HoverSeries<GenPoint>> series={series} windowRoot={windowRoot} suppress={dragging} describe={describe} />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </HoverChartFrame>
      {sessions.every(s => s.data.genPoints.length === 0) && (
        <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', marginTop: 8 }}>
          No generation activity recorded yet for the selected session(s) - send a message via the model's chat UI to see data here.
        </div>
      )}
    </div>
  )
}

interface PrefillSeries extends HoverSeries<PrefillPoint> { cached: boolean }

// ----- Prefill chart: X = prompt size (log scale when the range is wide) or time, Y = prefill speed (t/s), split cold/warm -----
function PrefillChart({ sessions, xMode, onFullscreen, fullscreen, heightPx }: ChartProps) {
  const timeMode = xMode === 'time'
  const [view, setView] = useState<ChartView | null>(null)
  const [dragging, setDragging] = useState(false)

  // Cold is a SOLID line in the session's color and warm a DASHED line in the
  // same color, so the session stays identifiable; hover windows also say
  // "Cold" or "Cached (warm)" explicitly.
  const series: PrefillSeries[] = sessions.flatMap((s, i) => {
    const color = SERIES_COLORS[i % SERIES_COLORS.length]
    const build = (cached: boolean): PrefillSeries => ({
      id: `${keyId(s.key)}:${cached ? 'warm' : 'cold'}`,
      label: `${s.data.templateNameSnapshot} \u2014 ${cached ? 'warm' : 'cold'}`,
      color,
      cached,
      points: s.data.prefillPoints
        .filter(p => p.cached === cached)
        .map(p => ({ x: timeMode ? elapsedSec(p, s) : p.promptSize, y: p.promptTps, data: p }))
        .sort((a, b) => a.x - b.x)
    })
    const cold = build(false)
    const warm = build(true)
    return warm.points.length > 0 ? [cold, warm] : [cold]
  })

  // Log scale needs the plotted values to span a wide ratio to generate
  // sensible ticks: with a narrow range recharts can produce a single tick
  // (or none) and the axis labels vanish. Use log only once the largest
  // prompt size is at least 10x the smallest; time is always linear.
  const allSizes = sessions.flatMap(s => s.data.prefillPoints.map(p => p.promptSize)).filter(n => n > 0)
  const minSize = allSizes.length ? Math.min(...allSizes) : 1
  const maxSize = allSizes.length ? Math.max(...allSizes) : 1
  const useLog = !timeMode && allSizes.length >= 2 && maxSize / Math.max(1, minSize) >= 10
  useEffect(() => setView(null), [timeMode, useLog])

  const describe = (ser: PrefillSeries, smp: { x: number; y: number; approx: boolean; point: { data: PrefillPoint } | null }) => {
    const lines: HoverLine[] = [{ text: ser.label, bold: true }]
    if (timeMode) {
      lines.push({ text: `Time: ${fmtElapsed(smp.x)}` })
      if (smp.point) lines.push({ text: `Prompt size: ${smp.point.data.promptSize.toLocaleString()} tok` })
    } else {
      lines.push({ text: `Prompt size: ${smp.x.toLocaleString()} tok` })
    }
    lines.push({ text: `${smp.approx ? 'Prefill (approx.)' : 'Prefill'}: ${fmtTps(smp.y)} t/s` })
    if (smp.point?.data.cachedTokens !== undefined) lines.push({ text: `Reused from cache: ${smp.point.data.cachedTokens.toLocaleString()} tok` })
    lines.push({ text: ser.cached ? 'Cached (warm)' : 'Cold', bold: true, color: ser.cached ? '#10b981' : '#f59e0b' })
    return lines
  }

  return (
    <div className="settings-section">
      <div className="settings-section-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span>Prefill Speed vs {timeMode ? 'Time' : 'Prompt Size'}</span>
        <ChartTitleActions fullscreen={fullscreen} onFullscreen={onFullscreen} view={view} onReset={() => setView(null)} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
        Requests through the reverse proxy report "Cached (warm)" exactly. Otherwise it is inferred from bursts far faster than this session's typical cold prefill.
        {' '}Solid line = cold, dashed line = cached (warm). Hover the chart to read values; "(approx.)" marks a value interpolated between recorded points.
      </div>
      <HoverChartFrame heightPx={heightPx}>
        {(windowRoot) => (
          <ResponsiveContainer>
            <ComposedChart accessibilityLayer={false} margin={{ top: 10, right: 20, bottom: 10, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis
                type="number" dataKey="x"
                name={timeMode ? 'Time' : 'Prompt size'}
                unit={timeMode ? undefined : ' tok'}
                tickFormatter={timeMode ? fmtElapsed : undefined}
                scale={useLog ? 'log' : 'linear'}
                domain={view ? view.x : useLog ? [minSize / 1.15, maxSize * 1.15] : [0, 'auto']}
                allowDataOverflow={!!view}
                ticks={useLog
                  ? logTicks(view ? view.x[0] : minSize / 1.15, view ? view.x[1] : maxSize * 1.15)
                  : view ? niceTicks(view.x[0], view.x[1], 7, timeMode ? TIME_STEPS : undefined) : undefined}
                allowDecimals={false}
                tickCount={6}
                stroke="var(--text-muted)" tick={{ fontSize: 11 }}
              />
              <YAxis type="number" dataKey="y" name="Prefill speed" unit=" t/s" domain={view ? view.y : [0, 'auto']} ticks={view ? niceTicks(view.y[0], view.y[1]) : undefined} allowDataOverflow={!!view} stroke="var(--text-muted)" tick={{ fontSize: 11 }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {series.map(s => (
                <Line
                  key={s.id}
                  type="linear" name={s.label} data={s.points} dataKey="y"
                  stroke={s.color} strokeWidth={2}
                  strokeDasharray={s.cached ? '5 4' : undefined}
                  dot={{ r: 3, fill: s.color, strokeWidth: s.cached ? 1 : 0, stroke: s.cached ? 'var(--surface)' : undefined }}
                  activeDot={false}
                  connectNulls isAnimationActive={false}
                />
              ))}
              {fullscreen && <ChartViewControl view={view} xLog={useLog} onView={setView} onDragging={setDragging} />}
              <ChartHoverLayer<PrefillPoint, PrefillSeries> series={series} xLog={useLog} windowRoot={windowRoot} suppress={dragging} describe={describe} />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </HoverChartFrame>
      {sessions.every(s => s.data.prefillPoints.length === 0) && (
        <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', marginTop: 8 }}>
          No prompt-processing activity recorded yet for the selected session(s).
        </div>
      )}
    </div>
  )
}
