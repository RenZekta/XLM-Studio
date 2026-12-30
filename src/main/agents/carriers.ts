import { execFile } from 'child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import http from 'http'
import { homedir } from 'os'
import { join } from 'path'
import { validKey, type AgentHub } from './hub'
import type { PeerNode } from '../../shared/agentMessages'

// The roads a message can take between machines. Each poll or request ends in hub.route, which
// deduplicates by content, so one message arriving over two roads lands once.

const TICK_MS = 30_000
const MAX_BODY = 1024 * 1024
const AGENTMAIL = 'https://api.agentmail.to/v0'
const KINDS: Record<string, { path: string; id: string }> = {
  commits: { path: 'commits?per_page=20', id: 'sha' },
  issues: { path: 'issues?state=all&sort=updated&per_page=20', id: 'number' },
  comments: { path: 'issues/comments?sort=created&direction=desc&per_page=30', id: 'id' },
  pulls: { path: 'pulls?state=all&sort=updated&per_page=20', id: 'number' }
}
export const SUBSCRIPTION_KINDS = Object.keys(KINDS)

const run = (cmd: string, args: string[], cwd?: string, env?: Record<string, string>): Promise<string> =>
  new Promise((resolve, reject) => execFile(cmd, args, { cwd, timeout: 60_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } },
    (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 300))) : resolve(String(stdout).trim()))))

export interface CarrierDeps {
  dir: string
  hub: () => AgentHub
  githubToken: () => string | null
  log: (message: string) => void
  // Stand-ins for the tailscale CLI and the APIs in checks.
  tailscale?: { ip: () => Promise<string | null>; whois: (ip: string) => Promise<string | null> }
  fetch?: typeof fetch
  // Where the gh CLI keeps its sign-ins.
  ghConfig?: string
}

export function createCarriers(deps: CarrierDeps) {
  const request = deps.fetch ?? fetch
  const tailscale = deps.tailscale ?? {
    ip: () => run('tailscale', ['ip', '-4']).then(o => o.split('\n')[0].trim() || null, () => null),
    whois: (ip: string) => run('tailscale', ['whois', '--json', ip]).then(o => {
      const d = JSON.parse(o)
      return String((d.Node ?? d.Machine)?.Name ?? '').split('.')[0] || null
    }).catch(() => null)
  }
  const settings = () => deps.hub().settings
  const peer = (node: string): PeerNode | undefined => settings().tailnet.peers.find(p => p.node === node)
  const problems = new Map<string, string>()
  const report = (what: string, err: unknown) => {
    const text = `${what}: ${(err as Error).message}`
    if (problems.get(what) !== text) deps.log(text)
    problems.set(what, text)
  }

  // ----- Tailnet -----
  let server: http.Server | null = null
  let listening: string | null = null

  const peerUrl = (node: string, path: string): string | null => {
    const p = peer(node)
    if (!p?.endpoint) return null
    return (/^https?:/.test(p.endpoint) ? p.endpoint : 'http://' + p.endpoint).replace(/\/+$/, '') + path
  }
  const peerHeaders = (): Record<string, string> => ({
    'content-type': 'application/json', ...(settings().tailnet.secret ? { 'x-ac-secret': settings().tailnet.secret } : {})
  })

  async function sendPeer(node: string, payload: Record<string, unknown>): Promise<{ ok: boolean; receipt: unknown }> {
    const url = peerUrl(node, '/ac')
    if (!url) return { ok: false, receipt: `no endpoint configured for node "${node}"` }
    try {
      const res = await request(url, { method: 'POST', headers: peerHeaders(), body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) })
      return { ok: res.ok, receipt: await res.json().catch(() => res.status) }
    } catch (err) {
      return { ok: false, receipt: (err as Error).message }
    }
  }

  async function roster(): Promise<{ node: string; sessions?: unknown[]; error?: string }[]> {
    return Promise.all(settings().tailnet.peers.map(async p => {
      try {
        const res = await request(peerUrl(p.node, '/roster')!, { headers: peerHeaders(), signal: AbortSignal.timeout(10_000) })
        const rows = (await res.json() as { sessions?: any[] }).sessions ?? []
        return { node: p.node, sessions: rows.map(e => ({ address: `${e.key}@${p.node}`, label: e.label })) }
      } catch (err) { return { node: p.node, error: (err as Error).message } }
    }))
  }

  async function incoming(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const { secret } = settings().tailnet
    const node = await tailscale.whois(String(req.socket.remoteAddress).replace(/^::ffff:/, ''))
    if (!node) return reply(403, { ok: false, error: 'not a tailnet peer' })
    if (secret && req.headers['x-ac-secret'] !== secret) return reply(403, { ok: false, error: 'bad secret' })
    const path = (req.url ?? '').replace(/\/+$/, '')
    if (req.method === 'GET' && path === '/roster') {
      return reply(200, { node: settings().node, sessions: deps.hub().agents().map(a => ({ key: a.key, label: a.label, ...(a.members ? { members: a.members } : {}) })) })
    }
    if (req.method !== 'POST' || path !== '/ac') return reply(404, { ok: false, error: 'unknown path' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > MAX_BODY) return reply(413, { ok: false, error: 'too large' })
    }
    let data: any
    try { data = JSON.parse(raw) } catch { return reply(400, { ok: false, error: 'bad json' }) }
    let from = String(data.from ?? '').trim()
    let to: string | undefined
    const known = peer(node)
    if (known) {
      // The tailnet proves the machine, and a machine speaks for its own addresses only.
      const [key, claimed] = from.split('@')
      from = validKey(key) && (!claimed || claimed === node) ? `${key}@${node}` : known.address || node
      to = String(data.to ?? '') || undefined
    }
    const r = await deps.hub().route({ from, to, subject: String(data.subject ?? ''), body: String(data.body ?? ''), thread: data.thread ? String(data.thread) : null })
    reply(200, r ? { ok: true, action: r.quarantined ? 'quarantine' : 'dispatch', detail: r.detail, msg_id: r.id } : { ok: true, duplicate: true })
  }

  async function listen(): Promise<void> {
    const { listen: wanted, port } = settings().tailnet
    const ip = wanted && settings().enabled ? await tailscale.ip() : null
    const address = ip ? `${ip}:${port}` : null
    if (address === listening) return
    server?.close()
    server = null
    listening = null
    problems.delete('Tailnet endpoint')
    if (wanted && settings().enabled && !ip) return report('Tailnet endpoint', new Error('Tailscale is not running'))
    if (!ip) return
    // Bound to the tailnet address, so it does not exist on any other network.
    const next = http.createServer((req, res) => { incoming(req, res).catch(err => { res.statusCode = 500; res.end(); report('Tailnet endpoint', err) }) })
    await new Promise<void>(resolve => {
      next.once('error', err => { report('Tailnet endpoint', err); resolve() })
      next.listen(port, ip, () => { server = next; listening = address; resolve() })
    })
  }

  // ----- Accounts signed in here: the gh CLI's and the one behind the token -----
  const ghHosts = join(deps.ghConfig ?? process.env.GH_CONFIG_DIR ?? (process.platform === 'win32' && process.env.APPDATA
    ? join(process.env.APPDATA, 'GitHub CLI')
    : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'gh')), 'hosts.yml')
  let tokenOwner: { token: string; login: string } | null = null

  async function localAccounts(): Promise<string[]> {
    const found = new Set<string>()
    try {
      let users = -1   // indent of a "users:" block while inside one
      for (const line of readFileSync(ghHosts, 'utf8').split(/\r?\n/)) {
        const indent = line.search(/\S/)
        if (indent < 0) continue
        if (indent <= users) users = -1
        const one = /^\s*user:\s*([\w-]+)/.exec(line)
        if (one) found.add(one[1])
        else if (/^\s*users:\s*$/.test(line)) users = indent
        else if (users >= 0) {
          const name = /^\s*([\w-]+):\s*$/.exec(line)
          if (name) found.add(name[1])
        }
      }
    } catch { /* gh is not signed in */ }
    const token = deps.githubToken()
    if (token && tokenOwner?.token !== token) {
      try {
        const res = await request('https://api.github.com/user', { headers: { 'user-agent': 'XLM-Studio', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) })
        if (res.ok) tokenOwner = { token, login: String((await res.json() as { login?: string }).login ?? '') }
      } catch { /* asked again next time */ }
    }
    if (token && tokenOwner?.token === token && tokenOwner.login) found.add(tokenOwner.login)
    return [...found]
  }

  // ----- Git channels -----
  async function channel(name: string): Promise<string> {
    const c = settings().gitChannels.find(c => c.name === name)
    if (!c || !validKey(name) || c.remote.startsWith('-')) throw new Error(`No git channel named "${name}".`)
    const local = join(deps.dir, 'git', name)
    if (!existsSync(join(local, '.git'))) {
      mkdirSync(join(deps.dir, 'git'), { recursive: true })
      await run('git', ['clone', '--', c.remote, local])
    }
    return local
  }
  // Fails harmlessly on an empty repository.
  const pull = (local: string) => run('git', ['pull', '--rebase', '--quiet'], local, identity).catch(() => '')
  const identity = { GIT_AUTHOR_NAME: 'xlm-studio', GIT_AUTHOR_EMAIL: 'ac@local', GIT_COMMITTER_NAME: 'xlm-studio', GIT_COMMITTER_EMAIL: 'ac@local' }

  async function sendGit(name: string, m: { msg_id: string; from_addr: string; subject: string; body: string; thread_id: string | null }): Promise<void> {
    const local = await channel(name)
    await pull(local)
    const dir = join('messages', /^[\w-]{1,64}$/.test(m.thread_id ?? '') ? m.thread_id! : '_untied')
    const rel = join(dir, `${m.msg_id}.json`)
    mkdirSync(join(local, dir), { recursive: true })
    writeFileSync(join(local, rel), JSON.stringify(m, null, 2) + '\n')
    await run('git', ['add', '--', rel], local)
    await run('git', ['commit', '-m', `ac: ${m.msg_id}`, '--', rel], local, identity)
    for (let attempt = 0; ; attempt++) {
      try { await run('git', ['push', 'origin', 'HEAD'], local); return }
      catch (err) { if (attempt === 2) throw err; await pull(local) }
    }
  }

  async function pollGit(): Promise<void> {
    for (const c of settings().gitChannels) {
      try {
        const local = await channel(c.name)
        await pull(local)
        const root = join(local, 'messages')
        for (const thread of existsSync(root) ? readdirSync(root) : []) {
          for (const file of readdirSync(join(root, thread))) {
            if (!file.endsWith('.json')) continue
            const m = JSON.parse(readFileSync(join(root, thread, file), 'utf8'))
            if (String(m.from_addr ?? '').endsWith('@' + settings().node)) continue
            await deps.hub().route({ from: String(m.from_addr ?? ''), subject: m.subject, body: m.body, thread: m.thread_id ?? null })
          }
        }
        problems.delete(`Git channel ${c.name}`)
      } catch (err) { report(`Git channel ${c.name}`, err) }
    }
  }

  // ----- GitHub subscriptions -----
  async function github(path: string, etag?: string): Promise<{ status: number; data: any; etag?: string }> {
    const token = deps.githubToken()
    const res = await request(`https://api.github.com/repos/${path}`, {
      headers: { 'user-agent': 'XLM-Studio', accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(etag ? { 'if-none-match': etag } : {}) },
      signal: AbortSignal.timeout(30_000)
    })
    return { status: res.status, data: res.status === 200 ? await res.json() : null, etag: res.headers.get('etag') ?? undefined }
  }

  const haystack = (item: any): string => [item.commit?.message, item.title, item.body, ...(item.labels ?? []).map((l: any) => l.name)].filter(Boolean).join(' ').toLowerCase()

  async function pollGithub(): Promise<void> {
    const file = join(deps.dir, 'subscriptions.json')
    let state: Record<string, { etag?: string; seen: string[] }> = {}
    try { state = JSON.parse(readFileSync(file, 'utf8')) } catch { /* first poll */ }
    // One fetch per repository, kind and branch, shared by every agent that asked for it.
    const plan = new Map<string, { repo: string; kind: string; branch: string; targets: Map<string, string[]> }>()
    for (const a of deps.hub().agents()) {
      for (const s of a.subscribe ?? []) {
        if (!/^[\w.-]+\/[\w.-]+$/.test(s.repo)) continue
        for (const kind of s.kinds.filter(k => KINDS[k])) {
          const key = `${s.repo}|${kind}|${s.branch ?? ''}`
          const entry = plan.get(key) ?? { repo: s.repo, kind, branch: s.branch ?? '', targets: new Map() }
          entry.targets.set(a.key, s.filter ?? [])
          plan.set(key, entry)
        }
      }
    }
    const { ignoreLocal, ignore } = settings().github
    const skipped = new Set([...ignore, ...(plan.size && ignoreLocal ? await localAccounts() : [])].map(a => a.toLowerCase()))
    for (const [key, { repo, kind, branch, targets }] of plan) {
      try {
        const known = state[key]
        const res = await github(`${repo}/${KINDS[kind].path}${kind === 'commits' && branch ? `&sha=${encodeURIComponent(branch)}` : ''}`, known?.etag)
        if (res.status === 304) continue
        if (res.status !== 200) throw new Error(`GitHub answered ${res.status}`)
        const items = (res.data as any[])
          .filter(i => kind !== 'issues' || !i.pull_request)
          .map(i => ({ id: String(i[KINDS[kind].id]), item: i }))
        const fresh = items.filter(x => !known?.seen.includes(x.id))
        state[key] = { etag: res.etag, seen: [...fresh.map(x => x.id), ...(known?.seen ?? [])].slice(0, 200) }
        problems.delete(`GitHub ${repo} ${kind}`)
        // The first look only notes what is already there.
        if (!known) continue
        for (const { id, item } of fresh.reverse()) {
          if (skipped.has(String(item.user?.login ?? item.author?.login ?? '').toLowerCase())) continue
          let text = haystack(item)
          // The issue or pull request this is, or comments on. Commits have none.
          const thread = kind === 'comments' ? String(item.issue_url ?? '').split('/').pop() : kind === 'commits' ? '' : String(item.number)
          for (const [agent, filter] of targets) {
            // "#12" pins that one thread; in commit messages it is text like any other term.
            const pinned = filter.filter(t => kind !== 'commits' && /^#\d+$/.test(t))
            const terms = filter.filter(t => !pinned.includes(t))
            const hit = () => terms.some(t => text.includes(t.toLowerCase()))
            if (filter.length && !pinned.includes(`#${thread}`) && !hit()) {
              // A comment also matches through the issue it is under.
              if (kind !== 'comments' || !terms.length) continue
              const parent = await github(`${repo}/issues/${thread}`)
              text += ' ' + haystack(parent.data ?? {})
              if (!hit()) continue
            }
            const first = String(item.commit?.message ?? item.title ?? '').split('\n')[0]
            await deps.hub().route({
              from: `subscribe@${settings().node}`, to: agent, thread: `gh:${repo}:${kind}`,
              subject: `[gh] ${repo}: ${kind} ${kind === 'commits' ? id.slice(0, 7) : '#' + id} ${first}`,
              body: `by ${item.user?.login ?? item.author?.login ?? ''}\n${item.html_url ?? ''}\n${String(item.body ?? '').slice(0, 600)}`
            }, true)
          }
        }
      } catch (err) { report(`GitHub ${repo} ${kind}`, err) }
    }
    if (plan.size) writeFileSync(file, JSON.stringify(state))
  }

  // ----- AgentMail -----
  async function mail(path: string, body?: unknown): Promise<any> {
    const res = await request(AGENTMAIL + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: `Bearer ${settings().email.apiKey}`, 'content-type': 'application/json', 'user-agent': 'XLM-Studio' },
      signal: AbortSignal.timeout(30_000)
    })
    if (!res.ok) throw new Error(`AgentMail answered ${res.status}`)
    return res.json()
  }
  const inbox = () => `/inboxes/${encodeURIComponent(settings().email.inbox)}/messages`
  const address = (v: any): string => Array.isArray(v) ? address(v[0]) : v?.email_address ?? v?.email ?? v?.address ?? String(v ?? '')

  async function sendEmail(to: string, subject: string, text: string): Promise<string | null> {
    if (!settings().email.inbox || !settings().email.apiKey) throw new Error('Email is not set up in Settings > Agent messaging.')
    const r = await mail(inbox() + '/send', { to: [to], subject, text })
    return r.thread_id ?? null
  }

  async function pollMail(): Promise<void> {
    const { inbox: own, apiKey } = settings().email
    if (!own || !apiKey) return
    try {
      const list = await mail(`${inbox()}?labels=unread&limit=50`)
      for (let m of list.messages ?? list.items ?? []) {
        // A list entry carries only a preview.
        if (m.message_id && !m.text) m = { ...m, ...await mail(`${inbox()}/${encodeURIComponent(m.message_id)}`).catch(() => ({})) }
        const from = address(m.from ?? m.from_)
        if (from.toLowerCase().includes(own.toLowerCase())) continue
        const sender = /<([^>]+)>/.exec(from)?.[1] ?? from
        await deps.hub().route({ from: sender, subject: m.subject ?? '', body: m.extracted_text ?? m.text ?? m.preview ?? '', thread: m.thread_id ?? null })
      }
      problems.delete('Email')
    } catch (err) { report('Email', err) }
  }

  // ----- Schedule -----
  let timer: NodeJS.Timeout | null = null
  let ticks = 0
  let busy = false
  async function tick(): Promise<void> {
    if (busy) return
    busy = true
    try {
      await listen()
      if (!settings().enabled) return
      if (ticks % 2 === 0) await pollMail()
      if (ticks % 4 === 0) { await pollGit(); await pollGithub() }
      ticks++
    } finally { busy = false }
  }

  return {
    sendPeer,
    sendGit,
    sendEmail,
    roster,
    listen,
    pollGit,
    pollGithub,
    pollMail,
    localAccounts,
    listening: () => listening,
    problems: () => [...problems.values()],
    start(): void {
      timer = setInterval(() => void tick().catch(err => report('Messaging', err)), TICK_MS)
      timer.unref?.()
      void tick().catch(err => report('Messaging', err))
    },
    close(): void {
      if (timer) clearInterval(timer)
      server?.close()
      server = null
      listening = null
    }
  }
}

export type Carriers = ReturnType<typeof createCarriers>
