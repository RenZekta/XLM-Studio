import { spawn } from 'child_process'
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

// How each harness is found on disk and resumed with a message. A woken agent keeps the permissions
// its harness gives a non-interactive run; nothing here widens them.

export interface Session { harness: string; session: string; cwd?: string; modified: number }

interface Door {
  binary: string
  // Arguments are fixed text and a checked session id, never message content.
  args: (session: string, prompt: string) => string[]
  // Whether the message itself can be given on stdin.
  stdin: boolean
}

export const DOORS: Record<string, Door> = {
  opencode: { binary: 'opencode', args: (s, p) => ['run', '-s', s, p], stdin: true },
  pi: { binary: 'pi', args: (s, p) => ['--session', s, '-p', p], stdin: true },
  qwen: { binary: 'qwen', args: (s, p) => ['--resume', s, '-p', p], stdin: true },
  kimi: { binary: 'kimi', args: (s, p) => ['-S', s, '-p', p], stdin: false },
  crush: { binary: 'crush', args: (s, p) => ['run', '-s', s, p], stdin: true },
  claude: { binary: 'claude', args: (s, p) => ['-p', '--resume', s, p], stdin: true },
  // No prompt argument: strands reads stdin only when none is given.
  strands: { binary: 'strands', args: s => ['-p', '--session-id', s], stdin: true },
  codex: { binary: 'codex', args: (s, p) => ['queue', '--thread', s, '--message', p], stdin: false }
}

// The env names of the agent-communication watcher, so a setup made for it carries over.
export const setting = (name: string, env: NodeJS.ProcessEnv = process.env): string | undefined => env['AC_' + name] || undefined

// The harness's own binary, unless AC_<HARNESS>_CMD names another.
export const commandFor = (harness: string, env: NodeJS.ProcessEnv = process.env): string =>
  setting(`${harness === 'opencode' ? 'OC' : harness.toUpperCase()}_CMD`, env) ?? DOORS[harness].binary

interface Steer {
  url: string
  headers: Record<string, string>
  body: unknown
  // Whether the answer means the session has the message.
  delivered: (text: string, status: number) => boolean
}

const json = (text: string): any => { try { return JSON.parse(text) } catch { return undefined } }

// Harnesses with a server take a message into a live session, mid-turn included.
const bearer = (token: string | undefined, scheme = 'Bearer'): Record<string, string> => (token ? { authorization: `${scheme} ${token}` } : {})

// Where a harness has two routes they are tried in turn.
const STEERS: Record<string, (session: string, text: string, env: NodeJS.ProcessEnv, home: string) => Steer | Steer[] | null> = {
  opencode(session, text, env) {
    const password = setting('OC_PASSWORD', env) ?? env.OPENCODE_SERVER_PASSWORD
    return {
      // Not /api/session/<id>/prompt: that one answers 200 once the message is filed, whether or not
      // anything runs it. This one starts an idle session and joins a running turn.
      url: `${setting('OC_BASE', env) ?? 'http://127.0.0.1:4096'}/session/${session}/prompt_async`,
      headers: bearer(password && Buffer.from('opencode:' + password).toString('base64'), 'Basic'),
      body: { parts: [{ type: 'text', text }] },
      // A build without the route answers 200 with its web page.
      delivered: (_, status) => status === 204
    }
  },
  kimi(session, text, env, home) {
    let token = setting('KIMI_TOKEN', env)
    if (!token) {
      try { token = readFileSync(join(env.KIMI_CODE_HOME || join(home, '.kimi-code'), 'server.token'), 'utf8').trim() } catch { return null }
    }
    return {
      url: `${setting('KIMI_BASE', env) ?? 'http://127.0.0.1:58627'}/api/v1/sessions/${session}/steer`,
      headers: bearer(token),
      body: { content: [{ type: 'text', text }] },
      // The server answers 200 and puts the verdict in `code`.
      delivered: answer => json(answer)?.code === 0
    }
  },
  qwen(session, text, env) {
    const url = `${setting('QWEN_BASE', env) ?? 'http://127.0.0.1:4170'}/session/${session}`
    const headers = bearer(env.QWEN_SERVER_TOKEN)
    return [
      // Joins the running turn at its next step; an idle session refuses (accepted: false).
      { url: url + '/mid-turn-message', headers, body: { message: text }, delivered: answer => json(answer)?.accepted === true },
      // Starts a turn. On a busy session it would only queue behind the running one.
      { url: url + '/prompt', headers, body: { prompt: [{ type: 'text', text }] }, delivered: answer => json(answer) !== undefined }
    ]
  }
}

export const canSteer = (harness: string): boolean => harness in STEERS

// False when no server takes it: none running, a session it does not know, or a refusal.
export async function steer(o: { harness: string; session: string; message: string; home?: string; env?: NodeJS.ProcessEnv }): Promise<boolean> {
  if (!validSession(o.session)) return false
  const requests = STEERS[o.harness]?.(o.session, o.message, o.env ?? process.env, o.home ?? homedir())
  for (const request of requests ? [requests].flat() : []) {
    try {
      const res = await fetch(request.url, {
        method: 'POST', headers: { 'content-type': 'application/json', ...request.headers }, body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(15_000), redirect: 'error'
      })
      if (res.ok && request.delivered(await res.text(), res.status)) return true
    } catch { return false }
  }
  return false
}

export const validSession = (s: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_.-]{5,127}$/.test(s)
// pi, qwen and strands keep sessions per project and resume them only from that folder, as does kimi.
export const needsCwd = (harness: string): boolean => harness === 'pi' || harness === 'qwen' || harness === 'kimi' || harness === 'strands'

export function harnessOfUserAgent(ua: string): string | undefined {
  return /^pi\//.test(ua) ? 'pi' : /^opencode\//i.test(ua) ? 'opencode' : /^QwenCode\//.test(ua) ? 'qwen' : /^kimi-code/.test(ua) ? 'kimi'
    : /crush/i.test(ua) ? 'crush' : /^claude-cli\//.test(ua) ? 'claude' : /^codex/i.test(ua) ? 'codex' : undefined
}

const list = (dir: string): string[] => { try { return readdirSync(dir) } catch { return [] } }
const mtime = (file: string): number => { try { return statSync(file).mtimeMs } catch { return 0 } }

function firstLine(file: string): any {
  try {
    const fd = openSync(file, 'r')
    const buf = Buffer.alloc(64 * 1024)
    const n = readSync(fd, buf, 0, buf.length, 0)
    closeSync(fd)
    return JSON.parse(buf.toString('utf8', 0, n).split('\n')[0])
  } catch { return null }
}

type SessionFile = { harness: string; session: string; file: string; cwd?: string; modified: number }

// Strands keeps sessions in the project (.agent/sessions) and lists the projects of its interactive
// runs under ~/.strands/sessions. A print-mode run is listed nowhere, so the agent's folder is looked
// at too.
function strandsFiles(home: string, cwd?: string): SessionFile[] {
  const root = join(home, '.strands', 'sessions')
  const dirs = new Map<string, string>()   // sessions folder -> project
  if (cwd) dirs.set(join(cwd, '.agent', 'sessions'), cwd)
  for (const name of list(root)) {
    const entry = name.startsWith('external-') && name.endsWith('.json') ? join(root, name) : join(root, name, 'workspace.json')
    try {
      const doc = JSON.parse(readFileSync(entry, 'utf8'))
      if (typeof doc.workspace === 'string') dirs.set(doc.directory ?? join(root, name), doc.workspace)
    } catch { /* not a listing */ }
  }
  const out: SessionFile[] = []
  for (const [dir, project] of dirs) {
    for (const session of list(dir)) {
      const agents = join(dir, session, 'scopes', 'agent')
      for (const agent of list(agents)) {
        const file = join(agents, agent, 'snapshots', 'snapshot_latest.json')
        const modified = mtime(file)
        if (modified) out.push({ harness: 'strands', session, file, cwd: project, modified })
      }
    }
  }
  return out
}

// Every session file of the harnesses that keep one, newest first.
function sessionFiles(home: string, cwd?: string): SessionFile[] {
  const out: SessionFile[] = strandsFiles(home, cwd)
  const pi = join(home, '.pi', 'agent', 'sessions')
  for (const dir of list(pi)) {
    for (const name of list(join(pi, dir))) {
      const m = /_([^_]+)\.jsonl$/.exec(name)
      if (m) out.push({ harness: 'pi', session: m[1], file: join(pi, dir, name), modified: mtime(join(pi, dir, name)) })
    }
  }
  const qwen = join(home, '.qwen', 'projects')
  for (const dir of list(qwen)) {
    for (const name of list(join(qwen, dir, 'chats'))) {
      const file = join(qwen, dir, 'chats', name)
      if (name.endsWith('.jsonl')) out.push({ harness: 'qwen', session: name.slice(0, -6), file, modified: mtime(file) })
    }
  }
  try {
    for (const line of readFileSync(join(home, '.kimi-code', 'session_index.jsonl'), 'utf8').split('\n')) {
      if (!line.trim()) continue
      const e = JSON.parse(line)
      const file = join(e.sessionDir, 'agents', 'main', 'wire.jsonl')
      out.push({ harness: 'kimi', session: e.sessionId, file, cwd: e.workDir, modified: mtime(file) })
    }
  } catch { /* no kimi sessions */ }
  return out.sort((a, b) => b.modified - a.modified)
}

export function findSession(want: { session?: string; marker?: string; cwd?: string }, home = homedir()): Session | null {
  const since = Date.now() - 24 * 3600_000
  for (const s of sessionFiles(home, want.cwd)) {
    let hit = !!want.session && s.session === want.session
    if (!hit && !want.session && want.marker && s.modified >= since) {
      try { hit = statSync(s.file).size < 50 * 1024 * 1024 && readFileSync(s.file, 'utf8').includes(want.marker) } catch { /* unreadable */ }
    }
    if (hit) return { harness: s.harness, session: s.session, cwd: s.cwd ?? firstLine(s.file)?.cwd, modified: s.modified }
  }
  return null
}

// Runs the harness. `stdin` carries the message; a .cmd shim needs the Windows shell, which only ever
// sees the fixed arguments.
export function runDoor(o: { bin: string; harness: string; session: string; prompt: string; message: string; cwd?: string; timeoutMs?: number }): Promise<{ ok: boolean; error?: string }> {
  const door = DOORS[o.harness]
  if (!door || !validSession(o.session)) return Promise.resolve({ ok: false, error: 'no way to resume this session' })
  const shell = process.platform === 'win32' && !/\.exe$/i.test(o.bin)
  const args = door.args(o.session, o.prompt)
  return new Promise(resolve => {
    let tail = ''
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(shell ? `"${o.bin}"` : o.bin, shell ? args.map(a => `"${a}"`) : args, { cwd: o.cwd, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (err) { return resolve({ ok: false, error: (err as Error).message }) }
    const timer = setTimeout(() => child.kill(), o.timeoutMs ?? 30 * 60_000)
    const keep = (d: Buffer) => { tail = (tail + d).slice(-400) }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    child.on('error', err => { clearTimeout(timer); resolve({ ok: false, error: err.message }) })
    child.on('close', code => { clearTimeout(timer); resolve(code === 0 ? { ok: true } : { ok: false, error: tail.trim() || `exit code ${code}` }) })
    child.stdin?.on('error', () => {})
    child.stdin?.end(door.stdin ? o.message : '')
  })
}
