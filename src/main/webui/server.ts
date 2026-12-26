import https from 'https'
import { createReadStream, statSync } from 'fs'
import { dirname, extname, join, normalize, sep } from 'path'
import type { IncomingMessage, ServerResponse } from 'http'
import type { Duplex } from 'stream'
import { LoginLimiter, SESSION_DAYS, Sessions } from './auth'
import { isPrivateAddress } from './network'
import { loginPage } from './loginPage'
import { sameOrigin } from '../chatGateway'

export const SESSION_COOKIE = 'xlm_session'
const MAX_BODY = 32 * 1024 * 1024

export function sessionToken(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === SESSION_COOKIE) return part.slice(at + 1).trim()
  }
  return undefined
}

export interface WebServerOptions {
  tls: { key: string; cert: string }
  // The built renderer (out/renderer), with web.html.
  staticDir: string
  sessions: Sessions
  account: string
  computer: string
  verifyPassword: (password: string) => Promise<boolean>
  rpc: (request: { channel: string; args: unknown[]; answer?: unknown; kind?: string; host: string }) => Promise<unknown>
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon'
}

function send(res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', ...headers })
  res.end(body)
}
const json = (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) =>
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body) ?? 'null', headers)

function readJson(req: IncomingMessage, limit: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) { reject(new Error('too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (e) { reject(e) } })
    req.on('error', reject)
  })
}

export function createWebServer(o: WebServerOptions) {
  const limiter = new LoginLimiter()
  const streams = new Map<ServerResponse, string>()
  const sockets = new Set<Duplex>()

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const address = req.socket.remoteAddress ?? ''
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('referrer-policy', 'no-referrer')
    if (!isPrivateAddress(address)) return json(res, 403, { error: 'Only devices on the same network (or Tailscale) can connect.' })
    const path = (req.url ?? '/').split('?')[0]
    const token = sessionToken(req)
    const signedIn = o.sessions.valid(token)

    if (req.method === 'POST') {
      // A JSON body and a matching Origin: neither a form nor a script of another site can send this.
      if (!sameOrigin(req) || !String(req.headers['content-type']).startsWith('application/json')) return json(res, 403, { error: 'Refused' })
      if (path === '/api/login') {
        const body = await readJson(req, 4096)
        if (!limiter.take(address)) return json(res, 429, { error: 'Too many attempts. Wait 15 minutes.' })
        let right = false
        try {
          right = await o.verifyPassword(String(body?.password ?? ''))
        } catch (e) {
          return json(res, 500, { error: e instanceof Error ? e.message : String(e) })
        }
        if (!right) return json(res, 401, { error: 'Wrong password' })
        limiter.succeeded(address)
        const cookie = `${SESSION_COOKIE}=${o.sessions.create()}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`
        return json(res, 200, { ok: true }, { 'set-cookie': cookie })
      }
      if (!signedIn) return json(res, 401, { error: 'Sign in first' })
      if (path === '/api/logout') {
        o.sessions.revoke(token!)
        closeStreams(token)
        return json(res, 200, { ok: true }, { 'set-cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` })
      }
      if (path === '/api/rpc') {
        const body = await readJson(req, MAX_BODY)
        if (typeof body?.channel !== 'string' || !Array.isArray(body.args)) return json(res, 400, { error: 'Bad request' })
        try {
          return json(res, 200, await o.rpc({ channel: body.channel, args: body.args, answer: body.answer, kind: body.kind, host: req.headers.host ?? '' }))
        } catch (e) {
          return json(res, 500, { error: e instanceof Error ? e.message : String(e) })
        }
      }
      return json(res, 404, { error: 'Not found' })
    }

    if (req.method !== 'GET') return json(res, 405, { error: 'Not allowed' })
    if (path === '/login') return send(res, 200, TYPES['.html'], loginPage(o.account, o.computer))
    if (!signedIn) {
      if (path === '/') { res.writeHead(302, { location: '/login' }); return void res.end() }
      return json(res, 401, { error: 'Sign in first' })
    }
    if (path === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
      res.write('retry: 2000\n\n')
      streams.set(res, token!)
      res.on('close', () => streams.delete(res))
      return
    }
    const root = normalize(o.staticDir)
    const file = normalize(join(root, path === '/' ? 'web.html' : path))
    // Public images (the icon, referenced as './icon.png') sit at the root next to the HTML;
    // serve them like assets, but keep the desktop's own index.html host-only.
    const allowed = file === join(root, 'web.html') || file.startsWith(join(root, 'assets') + sep) ||
      (dirname(file) === root && !file.endsWith('.html'))
    if (!allowed) return json(res, 404, { error: 'Not found' })
    try {
      const stat = statSync(file)
      if (!stat.isFile()) throw new Error('not a file')
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': stat.size,
        'cache-control': file.endsWith('.html') ? 'no-store' : 'private, max-age=31536000, immutable'
      })
      createReadStream(file).pipe(res)
    } catch {
      json(res, 404, { error: path === '/' ? 'The web UI is not built. Run "npm run build" first.' : 'Not found' })
    }
  }

  const server = https.createServer(o.tls, (req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) json(res, 400, { error: 'Bad request' }); else res.destroy() })
  })
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)) })

  function closeStreams(token?: string): void {
    for (const [res, owner] of streams) if (token === undefined || owner === token) { streams.delete(res); res.end() }
  }

  const beat = setInterval(() => {
    for (const [res, token] of streams) {
      if (o.sessions.valid(token)) res.write(': alive\n\n')
      else closeStreams(token)
    }
  }, 25_000)
  beat.unref()

  return {
    server,
    emit(channel: string, payload: unknown): void {
      if (!streams.size) return
      const data = `data: ${JSON.stringify({ channel, payload })}\n\n`
      for (const res of streams.keys()) res.write(data)
    },
    closeStreams,
    listen: (port: number) => new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => { server.off('error', reject); resolve() })
    }),
    close(): void {
      clearInterval(beat)
      closeStreams()
      server.close()
      for (const s of sockets) s.destroy()
    }
  }
}
