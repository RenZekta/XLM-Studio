// Monitoring tab backend. Since "Chat UI" mode opens llama-server's
// web UI in the user's DEFAULT SYSTEM BROWSER (shell.openExternal — see
// run-model in ipc.ts), the Electron main process has no visibility into
// individual chat requests/responses at all. The only viable data source is
// polling llama-server's own HTTP endpoints directly — specifically
// /metrics (Prometheus text format, enabled via --metrics, which run-model
// now force-adds to every launch). This module polls that endpoint every
// ~2s for each running template, derives rolling generation speed and
// prefill (prompt-processing) speed from the deltas between polls, and
// persists session history to disk with a configurable retention cap.
//
// A Strata session whose /metrics cannot be read is recorded from Strata's own
// log lines instead (recordStrataLog), and the reason is reported to the Logs.
//
// A model behind the reverse proxy is also measured request by request (trackRequest).
// Figures the engine puts in a response replace the polled ones for that request.
//
// Caveat (documented honestly, not hidden): llama-server's /metrics doesn't
// directly expose whether a given prompt-processing burst hit the KV cache
// (warm) or not (cold). We classify bursts as "cached (warm)" when their
// processing throughput is anomalously high relative to this session's own
// observed COLD median — cache hits skip actual compute for the reused
// prefix, so they're typically 5-50x faster than a genuine cold prefill on
// the same hardware. This is a heuristic, not a certainty from the protocol.

import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import * as http from 'http'
import { BrowserWindow, ipcMain, dialog } from 'electron'
import { engineDef, type EngineId } from '../shared/engines'
import type { RunOn } from '../shared/runOn'
import type { PerfRequest } from '../shared/requestMeter'
import type { TrackRequest } from './reverseProxy'
import { parseStrataMetrics, parseStrataLogLine } from './strataMetrics'
import { syncAresMetrics, type AresSyncState } from '../shared/aresMetrics'
import { basaltToLlamaMetrics } from '../shared/basaltMetrics'

export interface PerfGenPoint { ts: number; contextTokens: number; genTps: number }
export interface PerfPrefillPoint { ts: number; promptSize: number; promptTps: number; cached: boolean; cachedTokens?: number }
export interface PerfSessionMeta {
  id: string
  templateId: string
  templateNameSnapshot: string
  startedAt: number
  endedAt: number | null
  runOn?: RunOn
}
export interface PerfSessionData extends PerfSessionMeta {
  genPoints: PerfGenPoint[]
  prefillPoints: PerfPrefillPoint[]
  // Requests seen by the reverse proxy.
  requests?: PerfRequest[]
}

const MAX_REQUESTS = 1000
// Fewer reused tokens than this are the fixed start of a prompt, not a resumed conversation.
const WARM_TOKENS = 16

const POLL_INTERVAL_MS = 2000
// A loaded server can take a while to answer while it reads a long prompt.
const FETCH_TIMEOUT_MS = 10000
// How long a request's log line waits for /metrics to record the same request.
const LOG_GRACE_MS = 3500

let SESSIONS_DIR = ''
let INDEX_PATH = ''
let getLiveTemplateName: (templateId: string) => string | undefined = () => undefined
let getMaxSessions: () => number = () => 20
let isServerReady: (templateId: string) => boolean = () => false
let onNote: ((templateId: string, name: string, message: string) => void) | undefined
let onSessionEnded: ((templateId: string, summary: { firstTps: number | null; avgTps: number | null; endedAt: number }) => void) | undefined

// Active (currently running) sessions, keyed by templateId.
const active = new Map<string, {
  session: PerfSessionData
  port: number
  engine: EngineId
  apiKey?: string
  timer: NodeJS.Timeout
  // Where the poll-to-poll translation of Ares's metrics stands (shared/aresMetrics.ts).
  ares: AresSyncState | null
  // Last raw counters read from /metrics, for delta computation.
  lastPromptTokens: number
  lastPromptSeconds: number
  lastPredTokens: number
  lastPredSeconds: number
  // Rolling median of COLD prefill throughput (tok/s) observed this
  // session, used as the baseline for the cached-vs-cold heuristic above.
  coldThroughputSamples: number[]
  polling: boolean
  // Points /metrics or the proxy has recorded. A Strata session that has none is recorded from its log.
  httpPoints: number
  // False for an engine with no /metrics, which only the proxy measures.
  metrics: boolean
  proxied: boolean
  // Proxied requests in the engine. Polling waits for them, so that none is counted twice.
  inFlight: number
  // The next poll takes the counters as they are: the proxy has recorded what they grew by.
  absorb: boolean
  // Moves on when a request ends, voiding a poll that was already on its way.
  generation: number
  problem: string | null
  // The prompt read of the Strata request in flight, from its log lines.
  logPrompt: { first: { pos: number; elapsed: number } | null; last: { pos: number; elapsed: number } | null; total: number } | null
}>

function broadcast(channel: string, payload: any) {
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  })
}

function loadIndex(): PerfSessionMeta[] {
  try {
    if (existsSync(INDEX_PATH)) return JSON.parse(readFileSync(INDEX_PATH, 'utf-8'))
  } catch {}
  return []
}
function saveIndex(list: PerfSessionMeta[]) {
  try { writeFileSync(INDEX_PATH, JSON.stringify(list, null, 2)) } catch {}
}
function sessionFilePath(id: string) {
  return join(SESSIONS_DIR, `${id}.json`)
}
function saveSessionToDisk(session: PerfSessionData) {
  try { writeFileSync(sessionFilePath(session.id), JSON.stringify(session, null, 2)) } catch {}
}
function pruneHistory() {
  const max = Math.max(1, getMaxSessions())
  let index = loadIndex()
  // Oldest first by startedAt.
  index.sort((a, b) => a.startedAt - b.startedAt)
  while (index.length > max) {
    const removed = index.shift()
    if (removed) { try { unlinkSync(sessionFilePath(removed.id)) } catch {} }
  }
  saveIndex(index)
}

export function parsePrometheusMetrics(text: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    // Format: metric_name{labels} value  OR  metric_name value
    const m = trimmed.match(/^([a-zA-Z0-9_:]+)(?:\{[^}]*\})?\s+([-\d.eE+]+)/)
    if (m) {
      const val = parseFloat(m[2])
      if (!isNaN(val)) out[m[1]] = val
    }
  }
  return out
}

interface MetricsResult { metrics: Record<string, number> | null; problem?: string }

function fetchMetrics(port: number, engine: EngineId, apiKey?: string): Promise<MetricsResult> {
  return new Promise((resolve) => {
    // Strata answers /metrics with Prometheus text when Accept mentions
    // text/plain, so asking for both would never return the JSON it parses.
    const accept = engine === 'strata' ? 'application/json' : 'text/plain'
    // /metrics sits behind --api-key on every engine that has one. A server
    // given several keys takes any one of them, not the list.
    const key = apiKey?.split(',')[0].trim()
    const headers: Record<string, string> = { Accept: accept }
    if (key) headers.Authorization = `Bearer ${key}`
    const req = http.get({ host: '127.0.0.1', port, path: engineDef(engine).card?.launch.metrics?.path ?? '/metrics', timeout: FETCH_TIMEOUT_MS, headers }, (res) => {
      let data = ''
      // Decoded as a stream: a multi-byte character (a GPU name with a trademark sign, say)
      // split between two chunks would otherwise be damaged.
      res.setEncoding('utf8')
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        if (res.statusCode !== 200) { resolve({ metrics: null, problem: `answered ${res.statusCode}${res.statusCode === 401 ? ' (API key refused)' : ''}` }); return }
        const metrics = engine === 'strata' ? parseStrataMetrics(data) : parsePrometheusMetrics(data)
        resolve(metrics ? { metrics } : { metrics: null, problem: 'answered with something unreadable' })
      })
    })
    req.on('error', (err: NodeJS.ErrnoException) => resolve({ metrics: null, problem: `unreachable (${err.code ?? err.message})` }))
    req.on('timeout', () => { req.destroy(); resolve({ metrics: null, problem: 'timed out' }) })
  })
}

function emitPoint(templateId: string, entry: { session: PerfSessionData }, type: 'gen' | 'prefill', point: PerfGenPoint | PerfPrefillPoint) {
  if (type === 'gen') entry.session.genPoints.push(point as PerfGenPoint)
  else entry.session.prefillPoints.push(point as PerfPrefillPoint)
  broadcast('perf-data-point', { templateId, type, point })
}

function poll(templateId: string) {
  const entry = active.get(templateId)
  if (!entry || entry.polling || !entry.metrics || entry.inFlight > 0) return
  entry.polling = true
  const generation = entry.generation
  fetchMetrics(entry.port, entry.engine, entry.apiKey).then(({ metrics: m, problem }) => {
    entry.polling = false
    const stillActive = active.get(templateId)
    if (!stillActive) return  // stopped mid-flight
    if (stillActive.inFlight > 0 || stillActive.generation !== generation) return
    if (!m) {
      // Engines answer 503 on their routes while they load (llama.cpp from bind
      // time to model loaded, Strata's front end while its engine downloads), so
      // an answer read from the port before the server says ready says nothing
      // about Monitoring; only a problem seen after that mark is the user's.
      if (problem && problem !== stillActive.problem && isServerReady(templateId)) {
        stillActive.problem = problem
        onNote?.(templateId, stillActive.session.templateNameSnapshot,
          `Monitoring: /metrics on port ${stillActive.port} ${problem}.${stillActive.engine === 'strata' ? ` Speeds are read from this log instead.${problem.includes('401') ? ' Strata also enforces an API key saved in its own config or in STRATA_API_KEY: put the same key in the Template.' : ''}` : ''}`)
      }
      return
    }
    stillActive.problem = null

    // An engine that serves its own names is read through its translation into llama.cpp's.
    let counters = m
    if (engineDef(stillActive.engine).card?.launch.metrics?.format === 'ares') {
      const synced = syncAresMetrics(m, stillActive.ares)
      stillActive.ares = synced.state
      counters = synced.metrics
    } else if (engineDef(stillActive.engine).card?.launch.metrics?.format === 'basalt') {
      counters = basaltToLlamaMetrics(m)
    }
    const promptTokens = counters['llamacpp:prompt_tokens_total'] ?? stillActive.lastPromptTokens
    const promptSeconds = counters['llamacpp:prompt_seconds_total'] ?? stillActive.lastPromptSeconds
    const predTokens = counters['llamacpp:tokens_predicted_total'] ?? stillActive.lastPredTokens
    const predSeconds = counters['llamacpp:tokens_predicted_seconds_total'] ?? stillActive.lastPredSeconds
    const now = Date.now()
    if (stillActive.absorb) {
      stillActive.absorb = false
      Object.assign(stillActive, { lastPromptTokens: promptTokens, lastPromptSeconds: promptSeconds, lastPredTokens: predTokens, lastPredSeconds: predSeconds })
      return
    }

    // Generation-speed data point: fires whenever new tokens were predicted
    // since the last poll.
    const dPredTokens = predTokens - stillActive.lastPredTokens
    const dPredSeconds = predSeconds - stillActive.lastPredSeconds
    if (dPredTokens > 0 && dPredSeconds > 0) {
      const genTps = dPredTokens / dPredSeconds
      const contextTokens = Math.round(promptTokens + predTokens)
      const point: PerfGenPoint = { ts: now, contextTokens, genTps: Math.round(genTps * 100) / 100 }
      stillActive.httpPoints++
      emitPoint(templateId, stillActive, 'gen', point)
    }

    // Prefill-speed data point: fires whenever new prompt tokens were
    // processed since the last poll.
    const dPromptTokens = promptTokens - stillActive.lastPromptTokens
    const dPromptSeconds = promptSeconds - stillActive.lastPromptSeconds
    if (dPromptTokens > 0 && dPromptSeconds > 0) {
      const promptTps = dPromptTokens / dPromptSeconds
      // Heuristic cold/warm classification — see module header comment.
      // With very few samples, a single noisy early poll becomes
      // the "median" outright, and normal poll-to-poll timing variance can
      // easily look like a big jump — spuriously flagging an otherwise
      // perfectly normal COLD burst as "cached". Require a minimum number
      // of genuine cold samples before ever classifying anything as cached,
      // so early-session noise can't trigger a false positive.
      //
      // The original 4x threshold turned out to never
      // fire in practice. A real cache hit only skips compute for the
      // REUSED prefix — a typical chat turn reuses most of the previous
      // context but still has to cold-process the new user message, so the
      // BLENDED throughput for that request is nowhere near 4x faster than
      // pure-cold, even though a meaningful chunk of it genuinely was
      // cached. Lowered to a more realistic 2x, which is still comfortably
      // above normal poll-to-poll variance but low enough to actually catch
      // partial-cache-hit turns.
      const MIN_COLD_SAMPLES_BEFORE_CLASSIFYING = 3
      const CACHE_HIT_THRESHOLD_MULTIPLIER = 2
      const coldSamples = stillActive.coldThroughputSamples
      const coldMedian = coldSamples.length >= MIN_COLD_SAMPLES_BEFORE_CLASSIFYING
        ? [...coldSamples].sort((a, b) => a - b)[Math.floor(coldSamples.length / 2)]
        : null
      const cached = coldMedian !== null && promptTps > coldMedian * CACHE_HIT_THRESHOLD_MULTIPLIER
      if (!cached) {
        coldSamples.push(promptTps)
        if (coldSamples.length > 20) coldSamples.shift()
      }
      const point: PerfPrefillPoint = {
        ts: now, promptSize: Math.round(dPromptTokens),
        promptTps: Math.round(promptTps * 100) / 100, cached
      }
      stillActive.httpPoints++
      emitPoint(templateId, stillActive, 'prefill', point)
    }

    stillActive.lastPromptTokens = promptTokens
    stillActive.lastPromptSeconds = promptSeconds
    stillActive.lastPredTokens = predTokens
    stillActive.lastPredSeconds = predSeconds

    // Periodically persist so a crash/force-quit doesn't lose the whole session.
    saveSessionToDisk(stillActive.session)
  }).catch(() => { entry.polling = false })
}

export function initPerfMonitor(appRoot: string, opts: {
  getLiveTemplateName: (templateId: string) => string | undefined
  getMaxSessions: () => number
  isServerReady?: (templateId: string) => boolean
  // A problem worth telling the user about, for the Logs view.
  onNote?: (templateId: string, name: string, message: string) => void
  // Called once a session ends, with the first-poll and mean generation
  // tok/s observed during it (or null for either if no generation data
  // point was ever recorded). Used to persist "last session" speed stats
  // onto the Template itself (see Template.lastSessionFirstTps/AvgTps).
  onSessionEnded?: (templateId: string, summary: { firstTps: number | null; avgTps: number | null; endedAt: number }) => void
}) {
  SESSIONS_DIR = join(appRoot, 'perf-sessions')
  INDEX_PATH = join(SESSIONS_DIR, 'index.json')
  getLiveTemplateName = opts.getLiveTemplateName
  getMaxSessions = opts.getMaxSessions
  onSessionEnded = opts.onSessionEnded
  if (opts.isServerReady) isServerReady = opts.isServerReady
  onNote = opts.onNote
  if (!existsSync(SESSIONS_DIR)) { try { mkdirSync(SESSIONS_DIR, { recursive: true }) } catch {} }
}

export function startTracking(templateId: string, port: number, templateName: string, engine: EngineId = 'llama.cpp', apiKey?: string, runOn?: RunOn, proxied = false) {
  // A card engine is polled only when its card says it serves metrics.
  const format = engineDef(engine).card?.launch.metrics?.format
  const metrics = !engineDef(engine).card || format === 'prometheus' || format === 'ares' || format === 'basalt'
  if (!metrics && !proxied) return
  if (active.has(templateId)) stopTracking(templateId)  // shouldn't happen, but stay safe
  const session: PerfSessionData = {
    id: randomUUID(),
    templateId,
    templateNameSnapshot: templateName,
    runOn,
    startedAt: Date.now(),
    endedAt: null,
    genPoints: [],
    prefillPoints: []
  }
  const timer = setInterval(() => poll(templateId), POLL_INTERVAL_MS)
  active.set(templateId, {
    session, port, engine, apiKey, timer, ares: null,
    lastPromptTokens: 0, lastPromptSeconds: 0, lastPredTokens: 0, lastPredSeconds: 0,
    coldThroughputSamples: [], polling: false, httpPoints: 0, problem: null, logPrompt: null,
    metrics, proxied, inFlight: 0, absorb: false, generation: 0
  })
  broadcast('perf-session-started', { templateId, sessionId: session.id, startedAt: session.startedAt })
}

// Strata's own log lines as a source of speeds for a session whose /metrics gives
// none: the end of a request gives its generation speed, and the progress lines
// of its prompt read give a prefill speed. It waits briefly for /metrics to
// record the same request first, so a working endpoint is never doubled.
export function recordStrataLog(templateId: string, line: string) {
  const entry = active.get(templateId)
  if (!entry || entry.engine !== 'strata') return
  const ev = parseStrataLogLine(line)
  if (!ev) return
  if (ev.kind === 'prompt') {
    const mark = ev.read === null ? null : { pos: ev.read, elapsed: ev.elapsed }
    // The clock running backwards means a new request began without the last one ending.
    const p = entry.logPrompt && ev.elapsed >= (entry.logPrompt.last?.elapsed ?? 0) ? entry.logPrompt : { first: null, last: null, total: 0 }
    entry.logPrompt = { first: p.first ?? mark, last: mark ?? p.last, total: ev.total }
    return
  }
  const prompt = entry.logPrompt
  entry.logPrompt = null
  setTimeout(() => {
    if (active.get(templateId) !== entry || entry.httpPoints > 0) return
    const now = Date.now()
    if (ev.tps && ev.tokens >= 2) {
      emitPoint(templateId, entry, 'gen', { ts: now, contextTokens: (prompt?.total ?? 0) + ev.tokens, genTps: ev.tps })
    }
    const f = prompt?.first, l = prompt?.last
    if (f && l && l.pos > f.pos && l.elapsed > f.elapsed) {
      const promptTps = (l.pos - f.pos) / (l.elapsed - f.elapsed)
      emitPoint(templateId, entry, 'prefill', { ts: now, promptSize: l.pos - f.pos, promptTps: Math.round(promptTps * 100) / 100, cached: false })
    }
    saveSessionToDisk(entry.session)
  }, LOG_GRACE_MS)
}

// Puts the request into its session and tells the window.
function storeRequest(templateId: string, session: PerfSessionData, request: PerfRequest) {
  const list = (session.requests ??= [])
  const at = list.findIndex(r => r.id === request.id)
  if (at >= 0) list[at] = request
  else list.push(request)
  if (list.length > MAX_REQUESTS) list.splice(0, list.length - MAX_REQUESTS)
  broadcast('perf-request', { templateId, sessionId: session.id, request })
}

export function trackRequest(templateId: string): TrackRequest {
  return info => {
    const entry = active.get(templateId)
    if (!entry) return { progress: () => {}, done: () => {} }
    const startedAt = Date.now()
    let request: PerfRequest = {
      id: randomUUID(), startedAt, ...info, done: false, durationMs: 0, exact: false,
      promptTokens: null, cachedTokens: null, outputTokens: null, prefillTps: null, genTps: null, generationMs: null, ttftMs: null
    }
    entry.inFlight++
    storeRequest(templateId, entry.session, request)
    return {
      progress(outputTokens, ttftMs) {
        if (active.get(templateId) !== entry) return
        request = { ...request, outputTokens, ttftMs, durationMs: Date.now() - startedAt }
        storeRequest(templateId, entry.session, request)
      },
      done(result) {
        request = { ...request, ...result, done: true }
        entry.inFlight--
        entry.generation++
        storeRequest(templateId, entry.session, request)
        // Stopped while the request ran: the archived session gets its outcome.
        if (active.get(templateId) !== entry) {
          if (existsSync(sessionFilePath(entry.session.id))) saveSessionToDisk(entry.session)
          return
        }
        if (result.exact) entry.absorb = true
        const failed = (result.status ?? 0) >= 400
        // Speeds taken from the clock only fill in where the engine counts nothing itself.
        if (!failed && (result.exact || !entry.metrics)) addRequestPoints(templateId, entry, request)
        saveSessionToDisk(entry.session)
      }
    }
  }
}

function addRequestPoints(templateId: string, entry: { session: PerfSessionData; httpPoints: number }, r: PerfRequest) {
  const ts = Date.now()
  const read = r.promptTokens === null ? 0 : r.promptTokens - (r.cachedTokens ?? 0)
  if (r.genTps !== null) {
    entry.httpPoints++
    emitPoint(templateId, entry, 'gen', { ts, contextTokens: (r.promptTokens ?? 0) + (r.outputTokens ?? 0), genTps: r.genTps })
  }
  if (r.prefillTps !== null && read > 1) {
    entry.httpPoints++
    emitPoint(templateId, entry, 'prefill', { ts, promptSize: read, promptTps: r.prefillTps, cached: (r.cachedTokens ?? 0) >= WARM_TOKENS, cachedTokens: r.cachedTokens ?? 0 })
  }
}

export function stopTracking(templateId: string) {
  const entry = active.get(templateId)
  if (!entry) return
  clearInterval(entry.timer)
  active.delete(templateId)
  entry.session.endedAt = Date.now()
  // Switching models on request opens many sessions; one that saw nothing would push a real one out.
  const { genPoints, prefillPoints, requests } = entry.session
  if (entry.proxied && !genPoints.length && !prefillPoints.length && !requests?.length) {
    try { unlinkSync(sessionFilePath(entry.session.id)) } catch {}
    broadcast('perf-session-ended', { templateId, sessionId: entry.session.id })
    return
  }
  // Snapshot the CURRENT live name (not whatever it was at startTracking
  // time) when the session actually ends and gets archived, so a rename
  // mid-session is reflected in the persisted history entry.
  const liveName = getLiveTemplateName(templateId)
  if (liveName) entry.session.templateNameSnapshot = liveName
  saveSessionToDisk(entry.session)
  const index = loadIndex()
  index.push({
    id: entry.session.id, templateId: entry.session.templateId,
    templateNameSnapshot: entry.session.templateNameSnapshot,
    startedAt: entry.session.startedAt, endedAt: entry.session.endedAt, runOn: entry.session.runOn
  })
  saveIndex(index)
  pruneHistory()
  // First-detected and average generation tok/s for this session, for
  // display-ts / the templates list. Null (never 0) when no generation
  // point was ever recorded, so callers can tell "no data" from "measured
  // zero" — e.g. a session that only ever received an empty/aborted prompt.
  if (onSessionEnded) {
    const points = entry.session.genPoints
    const firstTps = points.length > 0 ? points[0].genTps : null
    const avgTps = points.length > 0 ? Math.round((points.reduce((sum, p) => sum + p.genTps, 0) / points.length) * 100) / 100 : null
    try { onSessionEnded(templateId, { firstTps, avgTps, endedAt: entry.session.endedAt as number }) } catch {}
  }
  broadcast('perf-session-ended', { templateId, sessionId: entry.session.id })
}

export function getActiveSessionsList(): { sessionId: string; templateId: string; templateName: string; startedAt: number }[] {
  return Array.from(active.entries()).map(([templateId, e]) => ({
    sessionId: e.session.id,
    templateId,
    // Live name lookup, so a rename is reflected immediately.
    templateName: getLiveTemplateName(templateId) || e.session.templateNameSnapshot,
    startedAt: e.session.startedAt
  }))
}

export function getActiveSessionData(templateId: string): PerfSessionData | null {
  const entry = active.get(templateId)
  if (!entry) return null
  return {
    ...entry.session,
    templateNameSnapshot: getLiveTemplateName(templateId) || entry.session.templateNameSnapshot
  }
}

export function registerPerfHandlers() {
  ipcMain.handle('perf-get-active-sessions', async () => getActiveSessionsList())

  ipcMain.handle('perf-get-active-session-data', async (_e, templateId: string) => getActiveSessionData(templateId))

  ipcMain.handle('perf-get-session-history', async () => {
    const index = loadIndex()
    index.sort((a, b) => b.startedAt - a.startedAt)  // newest first
    return index
  })

  ipcMain.handle('perf-get-session-data', async (_e, sessionId: string) => {
    try {
      const path = sessionFilePath(sessionId)
      if (!existsSync(path)) return null
      return JSON.parse(readFileSync(path, 'utf-8'))
    } catch { return null }
  })

  ipcMain.handle('perf-get-max-sessions', async () => getMaxSessions())
  ipcMain.handle('perf-set-max-sessions', async (_e, _n: number) => {
    // The caller (renderer, via modelDefaults) owns persisting the number
    // itself — this handler just triggers an immediate prune against
    // whatever getMaxSessions() now returns, so lowering the limit takes
    // effect right away instead of waiting for the next session to end.
    pruneHistory()
    return { success: true }
  })

  ipcMain.handle('perf-export-session', async (_e, sessionId: string) => {
    try {
      const path = sessionFilePath(sessionId)
      if (!existsSync(path)) return { success: false, error: 'Session not found' }
      const data = JSON.parse(readFileSync(path, 'utf-8'))
      const win = BrowserWindow.getFocusedWindow()
      const defaultName = `${(data.templateNameSnapshot || 'session').replace(/[^\w.-]+/g, '_')}-${new Date(data.startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
      const result = win
        ? await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] })
        : await dialog.showSaveDialog({ defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      writeFileSync(result.filePath, JSON.stringify(data, null, 2))
      return { success: true, path: result.filePath }
    } catch (e: any) { return { success: false, error: String(e) } }
  })

  ipcMain.handle('perf-export-all-active', async () => {
    try {
      const sessions = Array.from(active.values()).map(e => ({
        ...e.session,
        templateNameSnapshot: getLiveTemplateName(e.session.templateId) || e.session.templateNameSnapshot
      }))
      if (sessions.length === 0) return { success: false, error: 'No active sessions' }
      const win = BrowserWindow.getFocusedWindow()
      const defaultName = `active-sessions-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
      const result = win
        ? await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] })
        : await dialog.showSaveDialog({ defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      writeFileSync(result.filePath, JSON.stringify({ sessions }, null, 2))
      return { success: true, path: result.filePath }
    } catch (e: any) { return { success: false, error: String(e) } }
  })

  ipcMain.handle('perf-import-session', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      const result = win
        ? await dialog.showOpenDialog(win, { filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] })
        : await dialog.showOpenDialog({ filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] })
      if (result.canceled || !result.filePaths[0]) return { success: false, canceled: true }
      const raw = JSON.parse(readFileSync(result.filePaths[0], 'utf-8'))
      const toImport: PerfSessionData[] = Array.isArray(raw?.sessions) ? raw.sessions : [raw]
      let imported = 0
      for (const s of toImport) {
        if (!s || !s.genPoints) continue
        const id = s.id || randomUUID()
        const sessionToSave: PerfSessionData = { ...s, id }
        saveSessionToDisk(sessionToSave)
        const index = loadIndex()
        if (!index.some(x => x.id === id)) {
          index.push({ id, templateId: s.templateId || 'imported', templateNameSnapshot: s.templateNameSnapshot || 'Imported session', startedAt: s.startedAt || Date.now(), endedAt: s.endedAt || Date.now() })
          saveIndex(index)
        }
        imported++
      }
      pruneHistory()
      return { success: true, imported }
    } catch (e: any) { return { success: false, error: String(e) } }
  })
}

// Called from ipc.ts when the app is quitting, to stop timers cleanly.
export function stopAllTracking() {
  for (const templateId of Array.from(active.keys())) stopTracking(templateId)
}
