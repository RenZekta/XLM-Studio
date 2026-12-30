import http from 'http'
import net from 'net'
import type { Duplex } from 'stream'
import type { IncomingMessage, ServerResponse } from 'http'
import { decideRoute, findExact, type Handover, type RouteTemplate } from '../shared/reverseProxy'
import { conversationOf, isGenerationPath, isInferencePath, requestModel, ResponseMeter, type Measured, type RequestVia } from '../shared/requestMeter'
import { createModelQueue, QUEUE_TIMING, type QueueDeps, type QueueModel, type Resolution } from './modelQueue'

// Holds the Templates' ports: a request naming a Template starts it and is passed to its engine, which
// listens on a port of its own. modelQueue.ts orders the requests and decides what has to stop.

export interface ProxyTemplate extends RouteTemplate {
  port: number
  // Served to other devices, and the address to listen on then.
  lan: boolean
  host: string
  keys: string[]
}

export interface ProxyRunning extends QueueModel { enginePort: number; proxied: boolean }

export interface RequestInfo { endpoint: string; model: string | null; via: RequestVia; waitMs: number }
export interface RequestTrack {
  progress: (outputTokens: number, ttftMs: number | null) => void
  done: (result: Measured & { status?: number; aborted: boolean; durationMs: number }) => void
}
export type TrackRequest = (info: RequestInfo) => RequestTrack

export interface ProxyDeps extends Omit<QueueDeps, 'running'> {
  enabled: () => Promise<boolean>
  // Every Template the proxy can start.
  templates: () => Promise<ProxyTemplate[]>
  // Every running model, the longest running first.
  running: () => ProxyRunning[]
  track: (templateId: string) => TrackRequest
  // Told of each request that reaches a model.
  observe?: (headers: http.IncomingHttpHeaders, body: Buffer, templateId: string) => void
}

const MAX_REQUEST_BODY = 512 * 1024 * 1024
const RETRY_MS = 15_000
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::', 'host.docker.internal', 'host.containers.internal'])

export const isLoopbackAddress = (a: string | undefined): boolean => !!a && (a === '::1' || /^(::ffff:)?127\./.test(a))

const hostName = (host: string): string => (host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0]).toLowerCase()

// Whether a request may start and stop engines. A web page on the internet can reach a local port from the
// person's browser, directly or by pointing its own name at 127.0.0.1.
export function mayControl(req: IncomingMessage, remote: boolean): boolean {
  const host = req.headers.host ?? ''
  if (!remote && host && !LOOPBACK_NAMES.has(hostName(host))) return false
  const origin = req.headers.origin
  if (!origin) return req.headers['sec-fetch-site'] !== 'cross-site'
  // Desktop apps and browser extensions have schemes of their own.
  if (origin !== 'null' && !/^https?:/i.test(origin)) return true
  try {
    const url = new URL(origin)
    const name = hostName(url.host)
    return url.host === host || LOOPBACK_NAMES.has(name) || name.endsWith('.localhost') || (net.isIP(name) === 4 && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(name))
  } catch { return false }
}

const apiKeyOf = (req: IncomingMessage): string =>
  (req.headers.authorization || String(req.headers['x-api-key'] ?? '')).replace(/^Bearer\s+/i, '')

function corsHeaders(req: IncomingMessage): Record<string, string> {
  return req.headers.origin && mayControl(req, !isLoopbackAddress(req.socket.remoteAddress))
    ? { 'access-control-allow-origin': req.headers.origin, vary: 'Origin' }
    : {}
}

function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, text: string): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store', ...corsHeaders(req) })
  res.end(text)
}

const json = (req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void =>
  send(req, res, status, 'application/json', JSON.stringify(body))

const fail = (req: IncomingMessage, res: ServerResponse, status: number, message: string): void =>
  json(req, res, status, { error: { code: status, message, type: status === 401 ? 'authentication_error' : status === 404 ? 'invalid_request_error' : 'unavailable_error' } })

// The engine checks Host and Origin against each other, so both move to its port together. A request from
// another device reaches the engine over loopback, where only a loopback name is accepted.
function engineHeaders(req: IncomingMessage, enginePort: number): http.OutgoingHttpHeaders {
  const host = req.headers.host ?? ''
  const name = isLoopbackAddress(req.socket.remoteAddress) && host ? host.replace(/:\d+$/, '') : '127.0.0.1'
  const target = `${name}:${enginePort}`
  const out: http.OutgoingHttpHeaders = {}
  for (const [key, value] of Object.entries(req.headers)) if (!HOP_BY_HOP.includes(key)) out[key] = value
  out.host = target
  for (const key of ['origin', 'referer']) {
    const value = req.headers[key]
    if (typeof value !== 'string') continue
    try {
      const url = new URL(value)
      if (url.host === host) out[key] = `${url.protocol}//${target}${key === 'referer' ? url.pathname + url.search : ''}`
    } catch { /* passed as it is */ }
  }
  return out
}

export function forward(req: IncomingMessage, res: ServerResponse, enginePort: number, o: { body?: Buffer; track?: RequestTrack; headers?: http.OutgoingHttpHeaders } = {}): void {
  const headers = o.headers ?? engineHeaders(req, enginePort)
  if (o.body) headers['content-length'] = o.body.length
  else if (req.headers['content-length'] === undefined && req.headers['transfer-encoding']) headers['transfer-encoding'] = 'chunked'
  // A compressed response could not be measured.
  if (o.track) delete headers['accept-encoding']

  const startedAt = Date.now()
  let meter: ResponseMeter | null = null
  let status: number | undefined
  let reported = 0
  let settled = false
  const settle = (aborted: boolean) => {
    if (settled) return
    settled = true
    const m = (meter ?? new ResponseMeter(undefined, startedAt)).finish()
    o.track?.done({ ...m, status, aborted, durationMs: Date.now() - startedAt })
  }

  const upstream = http.request({ host: '127.0.0.1', port: enginePort, method: req.method, path: req.url, headers }, up => {
    status = up.statusCode ?? 502
    const out = { ...up.headers }
    for (const key of HOP_BY_HOP) delete out[key]
    if (typeof out.location === 'string') out.location = out.location.replace(`:${enginePort}`, `:${req.socket.localPort}`)
    res.writeHead(status, out)
    res.flushHeaders()
    if (o.track) {
      meter = new ResponseMeter(up.headers['content-type'], startedAt)
      up.on('data', (chunk: Buffer) => {
        const now = Date.now()
        meter!.push(chunk, now)
        if (now - reported >= 500 && meter!.outputChunks > 0) { reported = now; o.track!.progress(meter!.outputChunks, meter!.ttftMs) }
      })
    }
    up.on('error', () => res.destroy())
    up.pipe(res)
  })
  upstream.on('error', () => {
    status ??= 503
    if (res.headersSent) res.destroy()
    else fail(req, res, 503, 'The engine is not answering yet')
  })
  // A client that leaves (Stop in a chat) ends the generation in the engine too.
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy()
    settle(!res.writableFinished)
  })
  if (o.body) upstream.end(o.body)
  else req.pipe(upstream)
}

function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_REQUEST_BODY) { chunks.length = 0; resolve(null); req.destroy() }
      else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(null))
    req.on('close', () => resolve(null))
  })
}

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)

// What a browser shows on a port whose model is not up. It reloads until the chat UI is there.
function idlePage(title: string, detail: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="3">
<title>XLM Studio</title><style>:root{color-scheme:light dark}body{font:15px/1.6 system-ui,sans-serif;max-width:34em;margin:15vh auto;padding:0 20px}h1{font-size:20px}</style>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>`
}

interface PortState {
  server: http.Server | null
  host: string
  sockets: Set<Duplex>
  handover?: Handover
  error: string | null
}

export function createReverseProxy(deps: ProxyDeps, timing: Parameters<typeof createModelQueue>[1] = QUEUE_TIMING) {
  const ports = new Map<number, PortState>()
  let cached: { at: number; list: Promise<ProxyTemplate[]> } | null = null
  let changes: Promise<unknown> = Promise.resolve()
  let retry: NodeJS.Timeout | null = null
  let closed = false
  const queue = createModelQueue(deps, timing)

  const state = (port: number): PortState => {
    let s = ports.get(port)
    if (!s) ports.set(port, s = { server: null, host: '', sockets: new Set(), error: null })
    return s
  }

  // The model plain requests on a port go to.
  const primary = (port: number): ProxyRunning | null => deps.running().find(m => m.port === port) ?? null

  function templates(port: number, remote: boolean): Promise<ProxyTemplate[]> {
    if (!cached || Date.now() - cached.at > 1000) cached = { at: Date.now(), list: deps.templates() }
    return cached.list.then(all => all.filter(t => t.port === port && (!remote || t.lan)))
  }

  async function infer(port: number, remote: boolean, path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    if (!body) return fail(req, res, 413, 'The request is too large or was cut off')
    const model = requestModel(req.headers['content-type'], body)
    const arrived = Date.now()
    const s = state(port)
    const list = await templates(port, remote)
    const allowed = mayControl(req, remote)
    const key = apiKeyOf(req)

    // Asked again whenever the queue moves, since what is loaded decides what a name means.
    const resolve = (view: { primary: string | null; isRunning: (id: string) => boolean; waiting: boolean }): Resolution => {
      let running = view.primary
      if (remote && running && !list.some(t => t.id === running)) return { status: 403, error: 'The model running on this port is not served to other devices' }
      if (!allowed) {
        return running && view.isRunning(running) ? { target: running, via: 'running' } : { status: 403, error: 'Requests from this origin cannot start a model' }
      }
      // A wait is for the job that asked for it: its names mean what they say.
      const handover = view.waiting ? undefined : s.handover
      if (model && handover && view.isRunning(handover.to)) {
        const asked = findExact(model, list)
        if (asked && handover.from.has(asked.id)) running = handover.to
      }
      const route = decideRoute({ requested: model, templates: list, running, port, handover })
      const keys = list.flatMap(t => t.keys)
      if ('error' in route) {
        if (keys.length && !keys.includes(key)) return { status: 401, error: 'Invalid API Key' }
        return { status: 404, error: route.error }
      }
      if (!view.isRunning(route.target)) {
        const wanted = list.find(t => t.id === route.target)
        if (keys.length && !keys.includes(key) || wanted?.keys.length && !wanted.keys.includes(key)) return { status: 401, error: 'Invalid API Key' }
      } else if (s.handover && !view.waiting && (route.via === 'name' || route.via === 'match') && route.target !== s.handover.to) {
        s.handover = undefined
      }
      return route
    }

    const grant = await queue.acquire(port, resolve, cancel => res.on('close', cancel))
    if (!grant) return
    if ('error' in grant) {
      if (grant.status === 404) deps.log(null, `Reverse proxy: ${grant.error}`, true)
      return fail(req, res, grant.status, grant.error)
    }
    const running = deps.running().find(m => m.id === grant.id)
    if (res.destroyed || !running) {
      grant.release()
      return fail(req, res, 503, 'The model was stopped')
    }
    deps.observe?.(req.headers, body, grant.id)
    const track = deps.track(grant.id)({ endpoint: path, model, via: grant.via, waitMs: Date.now() - arrived })
    const asked = isGenerationPath(path) ? conversationOf(body) : null
    const noted: RequestTrack = !asked ? track : {
      progress: track.progress,
      done: result => {
        if ((result.status ?? 200) < 400) queue.note(grant.id, { ...asked, calledTools: !!result.calledTools, aborted: result.aborted })
        track.done(result)
      }
    }
    forward(req, res, running.enginePort, { body, track: noted })
    // After forward's own listener, so the answer is noted before the model is given up.
    res.on('close', grant.release)
  }

  const entry = (t: ProxyTemplate) => ({ id: t.modelId, object: 'model', created: 0, owned_by: 'xlm-studio' })

  async function listModels(port: number, remote: boolean, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const list = await templates(port, remote)
    const running = primary(port)
    const unique = (ids: Set<string>) => list.filter(t => !ids.has(t.modelId) && !!ids.add(t.modelId))
    const own = (status: number, body?: any) => {
      // The engine's own entry stays first and whole: its chat UI reads the model from it.
      if (body && Array.isArray(body.data)) {
        const extra = unique(new Set(body.data.map((m: any) => m.id))).filter(t => t.id !== running?.id)
        body.data.push(...extra.map(entry))
        return json(req, res, status, body)
      }
      return json(req, res, 200, { object: 'list', data: unique(new Set()).map(entry) })
    }
    if (running?.ready && (!remote || list.some(t => t.id === running.id))) {
      const headers = engineHeaders(req, running.enginePort)
      delete headers['accept-encoding']
      const up = http.request({ host: '127.0.0.1', port: running.enginePort, path: req.url, headers, timeout: 10_000 }, r => {
        const chunks: Buffer[] = []
        r.on('data', c => chunks.push(c))
        r.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let body: any = null
          try { body = JSON.parse(text) } catch { /* passed as it is */ }
          if (r.statusCode === 200 && body) own(200, body)
          else send(req, res, r.statusCode ?? 502, 'application/json', text)
        })
      })
      up.on('timeout', () => up.destroy(new Error('timeout')))
      up.on('error', () => fail(req, res, 503, 'The engine is not answering yet'))
      return void up.end()
    }
    const keys = list.flatMap(t => t.keys)
    if (keys.length && !keys.includes(apiKeyOf(req))) return fail(req, res, 401, 'Invalid API Key')
    own(200)
  }

  async function handle(port: number, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const remote = !isLoopbackAddress(req.socket.remoteAddress)
    const path = (req.url ?? '/').split('?')[0]
    const read = req.method === 'GET' || req.method === 'HEAD'
    if (req.method === 'POST' && isInferencePath(path)) return infer(port, remote, path, req, res)

    const running = primary(port)
    const reachable = !!running && (!remote || (await templates(port, true)).some(t => t.id === running.id))
    if (req.method === 'OPTIONS' && !running?.ready) {
      res.writeHead(204, { ...corsHeaders(req), 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': String(req.headers['access-control-request-headers'] ?? '*') })
      return void res.end()
    }
    const { loading } = queue.status()
    if (read && /\/(health)$/.test(path) && !reachable) {
      return loading ? fail(req, res, 503, 'Loading model') : json(req, res, 200, { status: 'ok' })
    }
    if (read && /^(\/v1)?\/models$/.test(path) && mayControl(req, remote)) return listModels(port, remote, req, res)
    const browsing = read && path === '/' && /text\/html/.test(req.headers.accept ?? '')
    if (browsing && !running?.ready) {
      const list = await templates(port, remote)
      const coming = running?.name ?? loading
      return send(req, res, 200, 'text/html', coming
        ? idlePage(`Loading ${coming}`, 'The chat opens here when it is ready.')
        : idlePage(`No model is running on port ${port}`, list.length && !list.some(t => t.keys.length)
          ? `Send a request naming one of these Templates, or start one in XLM Studio: ${list.map(t => t.modelId).join(', ')}.`
          : 'Start a Template in XLM Studio.'))
    }
    if (!running) return fail(req, res, 503, loading ? 'Loading model' : 'No model is running on this port')
    if (!reachable) return fail(req, res, 403, 'The model running on this port is not served to other devices')
    forward(req, res, running.enginePort)
  }

  function upgrade(port: number, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const running = primary(port)
    const remote = !isLoopbackAddress(req.socket.remoteAddress)
    void templates(port, remote).then(list => {
      if (!running || (remote && !list.some(t => t.id === running.id))) return void socket.destroy()
      const up = net.connect(running.enginePort, '127.0.0.1', () => {
        const headers = { ...engineHeaders(req, running.enginePort), connection: 'Upgrade', upgrade: req.headers.upgrade }
        const lines = Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map(x => `${k}: ${x}`))
        up.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`)
        up.write(head)
        up.pipe(socket).pipe(up)
      })
      up.on('error', () => socket.destroy())
      socket.on('error', () => up.destroy())
    })
  }

  function shut(port: number): Promise<void> {
    const s = ports.get(port)
    const server = s?.server
    if (!s || !server) return Promise.resolve()
    s.server = null
    return new Promise(resolve => {
      server.close(() => resolve())
      for (const socket of s.sockets) socket.destroy()
    })
  }

  async function open(port: number, host: string): Promise<string | null> {
    const s = state(port)
    // Changing the address drops open connections, so a busy port keeps the one it has.
    if (s.server && (s.host === host || s.sockets.size > 0)) return null
    await shut(port)
    const server = http.createServer((req, res) => {
      handle(port, req, res).catch(err => fail(req, res, 502, (err as Error).message))
    })
    server.on('upgrade', (req, socket, head) => upgrade(port, req, socket, head))
    server.on('connection', socket => { s.sockets.add(socket); socket.on('close', () => s.sockets.delete(socket)) })
    // A request can wait minutes for a model to load and then generate for longer.
    server.requestTimeout = 0
    server.keepAliveTimeout = 65_000
    s.error = await new Promise<string | null>(resolve => {
      server.once('error', (err: NodeJS.ErrnoException) => resolve(err.code === 'EADDRINUSE' ? 'used by another program' : err.message))
      server.listen(port, host, () => resolve(null))
    })
    if (!s.error) { s.server = server; s.host = host }
    return s.error
  }

  // Ports are opened and closed one change at a time.
  function change<T>(run: () => Promise<T>): Promise<T> {
    const next = changes.then(run, run)
    changes = next.catch(() => {})
    return next
  }

  async function reconcile(): Promise<void> {
    if (closed) return
    cached = null
    const on = await deps.enabled()
    const wanted = new Map<number, string>()
    if (on) {
      for (const t of await deps.templates()) {
        const host = t.lan ? t.host : '127.0.0.1'
        if (host !== '127.0.0.1' || !wanted.has(t.port)) wanted.set(t.port, host)
      }
    }
    let failed = false
    for (const port of new Set([...wanted.keys(), ...ports.keys()])) {
      const running = primary(port)
      const s = state(port)
      // A model started without the proxy holds the port itself.
      if (running && !running.proxied) { await shut(port); s.error = null; continue }
      // One started behind it keeps it, so switching the setting off does not cut the model off.
      const host = wanted.get(port) ?? (running ? s.host : null)
      if (!host) { await shut(port); s.error = null; continue }
      const before = s.error
      const error = await open(port, host)
      if (error) {
        failed = true
        if (error !== before) deps.log(null, `Reverse proxy: port ${port} is ${error}.`, false)
      }
    }
    if (retry) clearTimeout(retry)
    retry = failed ? setTimeout(() => void sync(), RETRY_MS) : null
    retry?.unref()
  }

  const sync = (): Promise<void> => change(reconcile)

  return {
    sync,
    queue,
    // Takes the port for a model that is about to start behind the proxy.
    claim: (port: number, host: string): Promise<string | null> => change(async () => (closed ? 'XLM Studio is quitting' : open(port, host))),
    // Gives the port up to a model that has to listen on it itself.
    release: (port: number): Promise<void> => change(() => shut(port)),
    handover(port: number, from: string[], to: string): void {
      const s = state(port)
      // A second switch keeps the names the first one covered.
      const earlier = s.handover && from.includes(s.handover.to) ? [...s.handover.from] : []
      s.handover = { from: new Set([...earlier, ...from].filter(id => id !== to)), to }
    },
    // The person stopped the model an agent had switched to: its names mean what they say again.
    forget(id: string): void {
      for (const s of ports.values()) if (s.handover?.to === id) s.handover = undefined
    },
    status(): { ports: number[]; errors: { port: number; error: string }[] } {
      const all = [...ports.entries()].sort((a, b) => a[0] - b[0])
      return {
        ports: all.filter(([, s]) => s.server).map(([p]) => p),
        errors: all.filter(([, s]) => !s.server && s.error).map(([port, s]) => ({ port, error: s.error! }))
      }
    },
    close(): void {
      closed = true
      queue.close()
      if (retry) clearTimeout(retry)
      for (const port of ports.keys()) void shut(port)
    }
  }
}

export type ReverseProxy = ReturnType<typeof createReverseProxy>
