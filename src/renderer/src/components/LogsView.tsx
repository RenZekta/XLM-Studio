import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useStore } from '../store/useStore'
import { ArrowDown, Terminal, Trash, Pause, Play, Upload } from 'lucide-react'
import SelectMenu from './SelectMenu'
import { listLogSources } from '../../../shared/logSources'

interface LogEntry {
  id: string
  name: string
  // 'stdout' / 'stderr' = raw llama-server output.
  // 'app' = app-level meta log (lifecycle / generation / chat-request / errors).
  stream: 'stdout' | 'stderr' | 'app'
  line: string
  ts: number
  seq?: number
}

// One log line. Memoized so that appending lines doesn't re-render every row
// already on screen (the list can hold 10000).
const LogRow = React.memo(function LogRow({ l, name }: { l: LogEntry; name: string }) {
  // App-level meta logs (lifecycle / generation / chat-request / errors)
  // get a subtle highlight (left blue bar + faint blue tint) so the user
  // can spot "important" events among the raw server output. Text colors
  // still follow the requested scheme: time=white, name=blue, rest=gray.
  const isApp = l.stream === 'app'
  return (
    <div
      style={{
        color: 'var(--text-secondary)',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
        padding: isApp ? '2px 6px 2px 8px' : '1px 0',
        margin: isApp ? '2px 0' : 0,
        borderRadius: isApp ? 4 : 0,
        borderLeft: isApp ? '3px solid var(--info-blue)' : 'none',
        background: isApp ? 'rgba(59,130,246,.06)' : 'transparent'
      }}
    >
      <span style={{ color: 'var(--text)', fontSize: 11 }}>
        [{new Date(l.ts).toLocaleTimeString()}]
      </span>{' '}
      <span style={{ color: 'var(--info-blue)', fontSize: 11, fontWeight: 600 }}>[{name}]</span>{' '}
      {l.line}
    </div>
  )
})

// Logs tab — displays a live streaming window of llama-server stdout/stderr.
// Logs now live in the global store (populated by a listener
// registered once at App root — see App.tsx) instead of local component state,
// so they persist across tab navigation until the app closes or the user hits
// Clear. This view is now a thin read-only + pause/filter layer over that
// global log list; "Pause" just stops the local view from re-rendering on new
// entries (the store keeps collecting them in the background either way, so
// nothing is lost while paused — resuming shows everything that arrived).
export default function LogsView() {
  const { cards, logs: storeLogs, logSources, clearLogs, logsSource, setLogsSource } = useStore()
  const [paused, setPaused] = useState(false)
  // While paused, freeze the displayed list at what it was the moment Pause
  // was pressed, rather than dropping subsequently-arriving lines entirely.
  const [pausedSnapshot, setPausedSnapshot] = useState<LogEntry[] | null>(null)
  const [filter, setFilter] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  // Tracks whether the user was scrolled to the bottom before the log list
  // last changed, so new lines only pull the view along when it was already
  // following the tail — otherwise a user scrolled up to read history would
  // get yanked back down on every incoming line.
  const stickToBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const logs = paused ? (pausedSnapshot || storeLogs) : storeLogs

  function togglePaused() {
    if (!paused) setPausedSnapshot(storeLogs)
    else setPausedSnapshot(null)
    setPaused(!paused)
  }

  function measureBottom(): boolean {
    const el = scrollRef.current
    const bottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 4
    setAtBottom(bottom)
    return bottom
  }

  function handleScroll() {
    stickToBottomRef.current = measureBottom()
  }

  function jumpToBottom() {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    stickToBottomRef.current = true
    setAtBottom(true)
  }

  // Auto-scroll to bottom when new logs arrive, but only if the user was
  // already at the bottom (not while paused, and not while scrolled up).
  useEffect(() => {
    if (!paused && scrollRef.current && stickToBottomRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [logs, paused])

  // Another source or filter, or new lines while scrolled up, move the bottom without a scroll event.
  useEffect(() => { measureBottom() }, [logs, logsSource, filter])

  const sources = useMemo(
    () => listLogSources(logSources, cards.map(c => c.template), cards.filter(c => c.status === 'running').map(c => c.template.id)),
    [logSources, cards]
  )
  const sourceOptions = [
    { value: 'all', label: 'Everything' },
    ...sources.map(s => ({ value: s.id, label: s.name }))
  ]
  // A source can leave the list (Clear, or a model stopped before logging anything), and showing
  // nothing selected would be worse than showing everything.
  const selectedModel = sourceOptions.some(o => o.value === logsSource) ? logsSource : 'all'

  const filteredLogs = useCallback(() => {
    let result = logs
    if (selectedModel !== 'all') result = result.filter(l => l.id === selectedModel)
    if (filter.trim()) {
      const q = filter.toLowerCase()
      result = result.filter(l => l.line.toLowerCase().includes(q))
    }
    return result
  }, [logs, selectedModel, filter])

  function handleClear() { clearLogs(); setPausedSnapshot(null) }

  // Each log entry's `name` field is a SNAPSHOT taken at
  // the moment that line was emitted (see App.tsx's server-log listener) —
  // if the template gets renamed later, old (and even new) log lines kept
  // showing the stale name baked in at emission time, while `id` (the
  // template's stable ID) never changes. Look up the CURRENT name from
  // `cards` by id at display/export time instead, falling back to the
  // frozen snapshot only if the template no longer exists (e.g. deleted).
  const templateNames = useMemo(() => new Map(cards.map(c => [c.template.id, c.template.name])), [cards])
  function liveName(l: LogEntry): string {
    return templateNames.get(l.id) || l.name
  }

  function handleExport() {
    const text = filteredLogs().map(l => `[${new Date(l.ts).toISOString()}] [${l.stream}] [${liveName(l)}] ${l.line}`).join('\n')
    const blob = new Blob([text], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `xlm-studio-logs-${Date.now()}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  const displayed = filteredLogs()
  const appLogCount = logs.filter(l => l.stream === 'app').length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Logs</h1>
          <p className="page-subtitle">
            Live server and engine build output · {displayed.length} lines {appLogCount > 0 ? `· ${appLogCount} events ` : ''}{paused ? '· Paused' : ''}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-ghost btn-icon" onClick={togglePaused} title={paused ? 'Resume' : 'Pause'}>
            {paused ? <Play size={15} /> : <Pause size={15} />}
          </button>
          <button className="btn btn-ghost btn-icon" onClick={handleExport} title="Export logs" disabled={logs.length === 0}>
            <Upload size={15} />
          </button>
          <button className="btn btn-ghost btn-icon text-danger" onClick={handleClear} title="Clear logs" disabled={logs.length === 0}>
            <Trash size={15} />
          </button>
        </div>
      </div>

      {/* Filter bar */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center' }}>
        <SelectMenu
          variant="compact"
          style={{ width: 200, flexShrink: 0 }}
          value={selectedModel}
          onChange={setLogsSource}
          options={sourceOptions}
          followEnd
        />
        <input
          className="form-input"
          style={{ flex: 1 }}
          type="text"
          placeholder="Filter logs..."
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
      </div>

      {/* Log window */}
      <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {!atBottom && (
        <button
          className="btn btn-secondary btn-icon"
          onClick={jumpToBottom}
          title="Jump to the latest line"
          aria-label="Jump to the latest line"
          style={{ position: 'absolute', bottom: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 1, background: 'var(--surface)', boxShadow: '0 2px 8px rgba(0,0,0,.25)' }}
        >
          <ArrowDown size={15} />
        </button>
      )}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={{
          flex: 1,
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-sm)',
          padding: 12,
          overflowY: 'auto',
          fontFamily: "var(--font-mono)",
          fontSize: 13,
          lineHeight: 1.5,
          minHeight: 0,
          // The app disables text selection globally by default
          // (body { user-select: none }), opted back in only for form
          // inputs — logs need it too, so users can select/copy a snippet
          // without exporting the whole file.
          userSelect: 'text',
          WebkitUserSelect: 'text',
          cursor: 'text'
        }}
      >
        {displayed.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', textAlign: 'center', padding: 40 }}>
            <Terminal size={28} style={{ display: 'block', margin: '0 auto 8px', opacity: 0.5 }} />
            No logs yet. Start a model to see server output, generation events, chat messages and lifecycle info here. Engine builds from source log here too.
          </div>
        ) : (
          displayed.map((l, i) => <LogRow key={l.seq ?? i} l={l} name={liveName(l)} />)
        )}
      </div>
      </div>
    </div>
  )
}
