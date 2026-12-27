import http from 'http'
import https from 'https'
import net from 'net'
import type { Duplex } from 'stream'
import type { IncomingMessage, ServerResponse } from 'http'
import { isInferencePath } from '../shared/requestMeter'
import { forward, type TrackRequest } from './reverseProxy'

// A local front for one running engine's chat. In 'llama-ui' mode the pages are llama.cpp's web UI, taken from a
// llama-server started without a model, and the API calls go to the engine. In 'engine' mode everything goes to
// the engine, so its own UI can be reached where the engine itself is not (another device, a framed window).

export interface GatewayInfo {
  alias: string
  contextSize: number
  vision: boolean
}

export interface GatewayOptions {
  enginePort: number
  // The UI-only llama-server; null serves the engine's own pages.
  uiPort: number | null
  host: string
  info?: () => GatewayInfo
  // Who may use it, where it listens beyond this computer. Left out, only loopback names are answered.
  authorize?: (req: IncomingMessage) => boolean
  // Set for other devices, whose sign-in cookie must not cross the network in clear text.
  tls?: { key: string; cert: string }
  // Set for an engine behind the reverse proxy, whose chat requests are measured too.
  track?: TrackRequest
}

const ENGINE_PATHS = /^\/(v1|health|tokenize|detokenize|apply-template|slots|metrics)(\/|$)/

// Headers that belong to one connection, plus the ones that would tell the engine about the browser in front.
const DROP_REQUEST = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host', 'origin', 'referer', 'cookie'])

export function isLoopbackHost(host: string | undefined): boolean {
  const name = (host ?? '').replace(/:\d+$/, '').toLowerCase()
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]'
}

// A browser sends Origin with every cross-site request that can change something. It must name the server itself.
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  try { return new URL(origin).host === req.headers.host } catch { return false }
}

function upstreamHeaders(req: IncomingMessage, port: number): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { host: `127.0.0.1:${port}` }
  for (const [name, value] of Object.entries(req.headers)) {
    if (!DROP_REQUEST.has(name) && !name.startsWith('sec-fetch-')) out[name] = value
  }
  if (req.headers['content-length'] === undefined && req.headers['transfer-encoding']) out['transfer-encoding'] = 'chunked'
  return out
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' })
  res.end(text)
}

export function proxy(req: IncomingMessage, res: ServerResponse, port: number, path = req.url ?? '/', track?: TrackRequest): void {
  const bare = path.split('?')[0]
  if (track && req.method === 'POST' && isInferencePath(bare)) {
    const tracked = track({ endpoint: bare, model: null, via: 'chat', waitMs: 0 })
    return forward(req, res, port, { headers: upstreamHeaders(req, port), track: tracked })
  }
  const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path, headers: upstreamHeaders(req, port) }, up => {
    const headers = { ...up.headers }
    delete headers['x-frame-options']
    const csp = headers['content-security-policy']
    if (typeof csp === 'string') headers['content-security-policy'] = csp.replace(/frame-ancestors[^;]*;?/i, '')
    res.writeHead(up.statusCode ?? 502, headers)
    res.flushHeaders()
    up.pipe(res)
  })
  upstream.on('error', () => {
    if (res.headersSent) res.destroy()
    else json(res, 503, { error: { code: 503, message: 'The engine is not answering yet', type: 'unavailable_error' } })
  })
  // A reader that leaves (Stop in the chat) must end the generation in the engine too.
  res.on('close', () => { if (!res.writableFinished) upstream.destroy() })
  req.pipe(upstream)
}

// llama.cpp's UI reads /props before anything else. Other engines have none, so it is answered from what the
// launch knows. The engine's own answer to /v1/models decides whether an API key is missing or it is still loading.
function props(req: IncomingMessage, res: ServerResponse, o: GatewayOptions): void {
  const probe = http.request({ host: '127.0.0.1', port: o.enginePort, path: '/v1/models', headers: upstreamHeaders(req, o.enginePort) }, up => {
    const chunks: Buffer[] = []
    up.on('data', c => chunks.push(c))
    up.on('end', () => {
      const status = up.statusCode ?? 502
      if (status !== 200) return json(res, status === 401 || status === 403 ? status : 503, { error: { code: status, message: status === 401 ? 'Invalid API Key' : 'The engine is not ready', type: 'error' } })
      let model = ''
      try { model = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).data?.[0]?.id ?? '') } catch { /* the Template's name is used */ }
      const info = o.info?.() ?? { alias: '', contextSize: 0, vision: false }
      json(res, 200, {
        role: 'model',
        model_alias: model || info.alias,
        model_path: model || info.alias,
        default_generation_settings: { n_ctx: info.contextSize, params: {} },
        total_slots: 1,
        modalities: { vision: info.vision, audio: false },
        chat_template: '',
        ui_settings: {},
        cors_proxy_enabled: false,
        build_info: 'XLM Studio'
      })
    })
  })
  probe.on('error', () => json(res, 503, { error: { code: 503, message: 'The engine is not answering yet', type: 'unavailable_error' } }))
  probe.end()
}

export function handleGatewayRequest(req: IncomingMessage, res: ServerResponse, o: GatewayOptions): void {
  const allowed = o.authorize ? o.authorize(req) : isLoopbackHost(req.headers.host)
  if (!allowed) return json(res, 401, { error: { code: 401, message: 'Sign in to XLM Studio first', type: 'error' } })
  if (!sameOrigin(req)) return json(res, 403, { error: { code: 403, message: 'Requests from other sites are refused', type: 'error' } })
  if (o.uiPort === null) return proxy(req, res, o.enginePort, req.url, o.track)
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/props' && req.method === 'GET') return props(req, res, o)
  if (ENGINE_PATHS.test(path) || (req.method !== 'GET' && req.method !== 'HEAD')) return proxy(req, res, o.enginePort, req.url, o.track)
  proxy(req, res, o.uiPort)
}

export function freePort(preferred: number, host: string): Promise<number> {
  const attempt = (port: number) => new Promise<number>((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(port, host, () => {
      const bound = (s.address() as net.AddressInfo).port
      s.close(() => resolve(bound))
    })
  })
  return attempt(preferred).catch(() => attempt(0))
}

export interface Gateway {
  port: number
  close: () => void
}

export async function startGateway(o: GatewayOptions, preferredPort: number): Promise<Gateway> {
  const handler = (req: IncomingMessage, res: ServerResponse) => handleGatewayRequest(req, res, o)
  const server = o.tls ? https.createServer(o.tls, handler) : http.createServer(handler)
  const sockets = new Set<Duplex>()
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  // A generation can run far longer than Node's default request timeout.
  server.requestTimeout = 0
  const port = await freePort(preferredPort, o.host)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, o.host, () => resolve())
  })
  return { port, close: () => { server.close(); for (const s of sockets) s.destroy() } }
}

// The gateway keeps one port per engine port, so the chat history a browser stores for it is found again.
export function gatewayPortFor(enginePort: number, offset: number): number {
  return enginePort + offset <= 65535 ? enginePort + offset : enginePort - offset
}
