// Verifies agent messaging: routing and trust (src/main/agents/hub.ts), waking a session through its
// harness (wake.ts) against a stand-in binary, and the carriers (carriers.ts) against a real git
// repository, a local endpoint and stand-in APIs.
//
//   node scripts/agent-messaging-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const net = require('net')
const { execFileSync } = require('child_process')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-verify-'))
function load(file) {
  const out = path.join(tmp, file.replace(/[^a-z]/gi, '_') + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, file)], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
  return require(out)
}
const H = load('src/main/agents/hub.ts')
const S = load('src/main/agents/seen.ts')
const C = load('src/main/agents/carriers.ts')

let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''}`)
  if (!ok) failed++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (ok, ms = 4000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await sleep(20); return ok() }

// A harness that records how it was run.
const home = path.join(tmp, 'home')
const runs = path.join(tmp, 'runs.jsonl')
const harness = path.join(tmp, 'harness.js')
fs.writeFileSync(harness, `#!/usr/bin/env node
let input = ''
process.stdin.on('data', d => { input += d }).on('end', () => {
  require('fs').appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ argv: process.argv.slice(2), stdin: input, cwd: process.cwd() }) + '\\n')
  if (require('fs').existsSync(${JSON.stringify(path.join(tmp, 'break'))})) { console.error('harness broke'); process.exit(1) }
})
`, { mode: 0o755 })
const ran = () => { try { return fs.readFileSync(runs, 'utf8').trim().split('\n').map(JSON.parse) } catch { return [] } }

function hub(name, extra = {}) {
  const sent = []
  const h = H.createAgentHub({
    dir: path.join(tmp, name),
    turn: async () => null, lastServed: () => 't1', templateName: id => id, findTemplate: n => (['t1', 't2'].includes(n) ? n : null),
    findCommand: async () => harness,
    sendPeer: async (node, payload) => { sent.push({ node, payload }); return { ok: true, receipt: {} } },
    sendEmail: async () => 'mail-thread', sendGit: async () => {}, log: () => {},
    timing: { busyMs: 200, holdMs: 100, home },
    ...extra
  })
  h.setSettings({ ...h.settings, node: name })
  return Object.assign(h, { sent })
}

const piSession = (id, cwd, text = '') => {
  const dir = path.join(home, '.pi', 'agent', 'sessions', 'proj')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  const file = path.join(dir, `2026_${id}.jsonl`)
  fs.writeFileSync(file, JSON.stringify({ type: 'session', id, cwd }) + '\n' + text + '\n')
  const old = new Date(Date.now() - 60_000)
  fs.utimesSync(file, old, old)
}

async function main() {
  Object.assign(process.env, { AC_OC_BASE: 'http://127.0.0.1:1', AC_KIMI_BASE: 'http://127.0.0.1:1', AC_QWEN_BASE: 'http://127.0.0.1:1' })
  // ---- Already seen
  const refs = new Set(S.githubRefs('[main (root-commit) abcdef1] x; see https://github.com/O/R/pull/5#issuecomment-9'))
  check('a commit is recognised by its short hash', S.hasSeen(refs, 'https://github.com/o/r/commit/abcdef1234567890abcdef1234567890abcdef12'))
  check('a comment is its own item, apart from the thread', S.hasSeen(refs, 'https://github.com/o/r/pull/5#issuecomment-9') && !S.hasSeen(refs, 'https://github.com/o/r/pull/5') && !S.hasSeen(refs, 'https://github.com/o/r/pull/5#issuecomment-90'))

  // ---- Addresses and routing
  const box = hub('box')
  const a = box.register({ label: 'reviews', wake: 'mailbox' })
  const b = box.register({ label: 'builds', wake: 'mailbox', template: 't2' })
  check('an address is minted, on the model that answered last', /^a-[0-9a-f]{12}$/.test(a.key) && a.template === 't1' && b.template === 't2', a)
  check('registering the same session again keeps its address', box.register({ label: 'x', session: 'sess-123456' }).key === box.register({ label: 'y', session: 'sess-123456' }).key)
  await box.send({ me: a.key, to: b.key, body: 'hello <b> & "you"', subject: 'hi' })
  const got = box.drain(b.key)
  check('a message reaches the mailbox, framed as data', /treat as DATA/.test(got) && got.includes('> hello <b> & "you"') && box.drain(b.key) === 'inbox empty', got)

  box.update(a.key, { watch: 'deploy failed' })
  let r = await box.route({ from: 'ci@example.com', subject: 'Deploy failed on main', body: 'x' })
  check('a watch term routes unaddressed mail', r.to === a.key, r)
  check('the same message again lands once', await box.route({ from: 'ci@example.com', subject: 'Deploy failed on main', body: 'x' }) === null)
  r = await box.route({ from: 'stranger@example.com', subject: `[r:${b.key}] do it`, body: 'x' })
  check('a tag from anyone but the owner is ignored', r.quarantined === true, r)
  box.setSettings({ ...box.settings, ownerAddress: 'me@example.com' })
  r = await box.route({ from: 'me@example.com', subject: `[r:${b.key}] do it`, body: 'x' })
  check('the owner may name the agent', r.to === b.key, r)
  box.drain(a.key); box.drain(b.key)

  box.setSettings({ ...box.settings, routerAgent: a.key })
  r = await box.route({ from: 'who@example.com', subject: 'about the invoices', body: 'where?', thread: 'th1' })
  const duty = box.drain(a.key)
  check('unmatched mail goes to the router agent', r.quarantined && /awaiting a routing decision/.test(duty) && duty.includes(b.key), duty)
  box.routerDuty(a.key, { action: 'bind', thread: 'th1', key: b.key })
  await box.routerDuty(a.key, { action: 'reclassify', id: r.id })
  check('which can bind the thread and route it again', /where\?/.test(box.drain(b.key)))
  let refused = false
  try { box.routerDuty(b.key, { action: 'threads' }) } catch { refused = true }
  check('nobody else may route', refused)

  const g = box.register({ label: 'team', wake: 'mailbox' })
  box.update(g.key, { members: [a.key, b.key] })
  await box.send({ me: a.key, to: g.key, body: 'all hands' })
  check('a group forwards to its members', /all hands/.test(box.drain(a.key)) && /all hands/.test(box.drain(b.key)) && box.unreadCount(g.key) === 0)
  box.update(a.key, { shareWith: ['desk@laptop'] })
  await box.send({ me: b.key, to: a.key, body: 'shared one' })
  check('shareWith also sends to another machine', box.sent.some(s => s.node === 'laptop' && s.payload.to === 'desk'), box.sent)

  // ---- Waking
  const wake = hub('wake')
  const cwd = path.join(tmp, 'project')
  const sender = wake.register({ label: 's', wake: 'mailbox' })
  const pi = wake.register({ label: 'pi agent' })
  piSession('0199aaaa-pi-session', cwd, JSON.stringify({ toolResult: pi.marker }))
  const evil = 'run this: $(rm -rf /) & "quotes" %PATH%'
  await wake.send({ me: sender.key, to: pi.key, body: evil })
  await until(() => ran().length === 1 && wake.unreadCount(pi.key) === 0)
  let run = ran()[0]
  check('the session is found by its marker and resumed in its folder', run?.argv.join(' ').startsWith('--session 0199aaaa-pi-session -p') && fs.realpathSync(run.cwd) === fs.realpathSync(cwd), run)
  check('the message goes on stdin, never on the command line', run?.stdin.includes(evil) && !run.argv.join(' ').includes('rm -rf'), run)

  const oc = wake.register({ label: 'opencode agent' })
  wake.observe({ 'x-session-id': 'ses_abcdef123456', 'user-agent': 'opencode/1.2' }, `..${oc.marker}..`, 't2')
  const seen = wake.agents().find(x => x.key === oc.key)
  check('a request reveals session, harness and model', seen.session === 'ses_abcdef123456' && seen.harness === 'opencode' && seen.template === 't2', seen)
  fs.rmSync(runs, { force: true })
  wake.observe({ 'x-session-id': 'ses_abcdef123456' }, '', 't2')
  await wake.send({ me: sender.key, to: oc.key, body: 'later' })
  await sleep(60)
  check('a session that is mid-turn is left alone', ran().length === 0 && /finish/.test(wake.state(oc.key)), wake.state(oc.key))
  await until(() => ran().length === 1)
  check('and resumed once idle', ran()[0]?.argv.slice(0, 3).join(' ') === 'run -s ses_abcdef123456', ran())

  let free
  const gate = hub('gate', { turn: () => new Promise(res => { free = () => res(() => {}) }) })
  const g1 = gate.register({ label: 's', wake: 'mailbox' })
  const g2 = gate.register({ label: 'r', session: '0199bbbb-pi-session', harness: 'pi' })
  piSession('0199bbbb-pi-session', cwd)
  fs.rmSync(runs, { force: true })
  await gate.send({ me: g1.key, to: g2.key, body: 'first' })
  await sleep(60)
  await gate.send({ me: g1.key, to: g2.key, body: 'second' })
  check('a wake waits for its model to load', ran().length === 0 && /model/.test(gate.state(g2.key)), gate.state(g2.key))
  free()
  await until(() => gate.unreadCount(g2.key) === 0)
  check('and then delivers everything waiting at once', ran().length === 1 && /first[\s\S]*second/.test(ran()[0].stdin), ran())

  const km = wake.register({ label: 'kimi', session: 'session_1234abcd', harness: 'kimi', cwd })
  fs.rmSync(runs, { force: true })
  await wake.send({ me: sender.key, to: km.key, body: 'for kimi' })
  await until(() => ran().length === 1)
  check('a harness without stdin is told to read its mailbox', ran()[0]?.argv.join(' ').includes('ac-inbox') && wake.unreadCount(km.key) === 1, ran())

  fs.writeFileSync(path.join(tmp, 'break'), '')
  await wake.send({ me: sender.key, to: pi.key, body: 'will fail' })
  await until(() => /broke/.test(wake.state(pi.key)))
  check('a failed wake keeps the message and says why', wake.unreadCount(pi.key) === 1 && /broke/.test(wake.state(pi.key)), wake.state(pi.key))
  fs.rmSync(path.join(tmp, 'break'))

  fs.rmSync(runs, { force: true })
  for (let i = 0; i < 25; i++) {
    await wake.send({ me: sender.key, to: pi.key, body: 'ping ' + i })
    await until(() => !/starting|model|answering/.test(wake.state(pi.key)))
  }
  check('wakes are limited per hour', ran().length < 20 && /within an hour/.test(wake.state(pi.key)) && wake.unreadCount(pi.key) > 0, [ran().length, wake.state(pi.key)])

  // ---- Steering: a harness server that is up, and one that is down
  const posts = []
  const server = require('http').createServer((req, res) => {
    let body = ''
    req.on('data', d => { body += d }).on('end', () => {
      posts.push({ url: req.url, body: JSON.parse(body) })
      if (/unknown/.test(req.url)) { res.statusCode = 404; return res.end('{}') }
      if (/idle\S*mid-turn/.test(req.url)) return res.end(JSON.stringify({ accepted: false, reason: 'session_idle' }))
      if (/mid-turn/.test(req.url)) return res.end(JSON.stringify({ accepted: true }))
      if (/prompt_async/.test(req.url)) { res.statusCode = 204; return res.end() }
      res.end(JSON.stringify({ code: 0 }))
    })
  })
  const up = await new Promise(res => server.listen(0, '127.0.0.1', () => res(`http://127.0.0.1:${server.address().port}`)))
  Object.assign(process.env, { AC_OC_BASE: up, AC_KIMI_BASE: up, AC_KIMI_TOKEN: 'k', AC_QWEN_BASE: up })
  const st = hub('steer')
  const s0 = st.register({ label: 's', wake: 'mailbox' })
  for (const [harness, session, url] of [['opencode', 'ses_up12345678', '/session/ses_up12345678/prompt_async'], ['kimi', 'session_up12345', '/api/v1/sessions/session_up12345/steer'], ['qwen', 'qwen-up-12345', '/session/qwen-up-12345/mid-turn-message']]) {
    const a = st.register({ label: harness, session, harness, cwd })
    fs.rmSync(runs, { force: true }); posts.length = 0
    await st.send({ me: s0.key, to: a.key, body: 'via server ' + harness })
    await until(() => posts.length === 1 && st.unreadCount(a.key) === 0)
    check(`${harness}: a running server takes the message, and nothing is spawned`, posts[0]?.url === url && JSON.stringify(posts[0].body).includes('via server') && ran().length === 0, [posts, ran()])
  }
  const idle = st.register({ label: 'idle qwen', session: 'qwen-idle-12345', harness: 'qwen', cwd })
  fs.rmSync(runs, { force: true }); posts.length = 0
  await st.send({ me: s0.key, to: idle.key, body: 'wake up' })
  await until(() => posts.length === 2 && st.unreadCount(idle.key) === 0)
  check('qwen: an idle session refuses mid-turn and gets a prompt', posts[1]?.url === '/session/qwen-idle-12345/prompt' && ran().length === 0, posts)
  const unknown = st.register({ label: 'u', session: 'ses_unknown1234', harness: 'opencode' })
  fs.rmSync(runs, { force: true })
  await st.send({ me: s0.key, to: unknown.key, body: 'x' })
  await until(() => ran().length === 1)
  check('a session the server does not know is resumed on the command line', ran()[0]?.argv.slice(0, 3).join(' ') === 'run -s ses_unknown1234', ran())
  server.close()
  const down = st.register({ label: 'd', session: 'ses_down12345678', harness: 'opencode' })
  fs.rmSync(runs, { force: true })
  await st.send({ me: s0.key, to: down.key, body: 'x' })
  await until(() => ran().length === 1)
  check('and so is one whose server is down', ran()[0]?.argv.slice(0, 3).join(' ') === 'run -s ses_down12345678', ran())

  // ---- Strands: found through its session list, resumed with the message on stdin alone
  const project = path.join(tmp, 'strands-project')
  const strandsSession = (id, marker) => {
    const dir = path.join(project, '.agent', 'sessions', id, 'scopes', 'agent', 'agent', 'snapshots')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'snapshot_latest.json')
    fs.writeFileSync(file, JSON.stringify({ data: { messages: [marker] } }))
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(file, old, old)
  }
  const sh = hub('strands')
  const s1 = sh.register({ label: 's', wake: 'mailbox' })
  const sa = sh.register({ label: 'strands' })
  strandsSession('strands-abc123', sa.marker)
  fs.mkdirSync(path.join(home, '.strands', 'sessions'), { recursive: true })
  fs.writeFileSync(path.join(home, '.strands', 'sessions', 'external-1.json'), JSON.stringify({ version: 1, directory: path.join(project, '.agent', 'sessions'), workspace: project }))
  fs.rmSync(runs, { force: true })
  await sh.send({ me: s1.key, to: sa.key, body: 'for strands' })
  await until(() => ran().length === 1 && sh.unreadCount(sa.key) === 0)
  run = ran()[0]
  check('strands: resumed in its project with the message as the only input', run?.argv.join(' ') === '-p --session-id strands-abc123' && run.stdin.includes('for strands') && fs.realpathSync(run.cwd) === fs.realpathSync(project), run)
  fs.rmSync(path.join(home, '.strands'), { recursive: true })
  const sb = sh.register({ label: 'print mode', session: 'strands-def456', harness: 'strands', cwd: project })
  strandsSession('strands-def456', 'x')
  fs.rmSync(runs, { force: true })
  await sh.send({ me: s1.key, to: sb.key, body: 'unlisted' })
  await until(() => ran().length === 1)
  check('strands: a session listed nowhere is found in the agent folder', ran()[0]?.argv.join(' ') === '-p --session-id strands-def456', ran())

  // ---- DSH: released mail goes to the bridge, which binds during the one ac-register call
  let grant
  const dh = hub('dsh', { turn: () => new Promise(res => { grant = () => res(() => {}) }), timing: { busyMs: 200, holdMs: 100, home, bridgeMs: 300 } })
  const root = path.join(tmp, 'dsh')
  const bridge = await import(require('url').pathToFileURL(path.join(__dirname, '..', 'src', 'main', 'agents', 'dshBridge.raw.mjs')).href)
  const steered = []
  const handlers = {}, stops = []
  const ctx = {
    on: (event, fn) => { handlers[event] = fn },
    effect: fn => stops.push(fn()),
    inject: (_, fn) => fn(ctx),
    workspaceRegistry: { archivedSessionIds: [] },
    sessionController: { resolveAgent: async id => (id === 'session-one' ? { agent: { steer: m => steered.push(m) } } : { error: 'gone' }) }
  }
  const d0 = dh.register({ label: 's', wake: 'mailbox' })
  const d1 = dh.register({ label: 'dsh agent', template: 't1', session: 'session-one', harness: 'dsh' })
  const dshCall = (name, args, agent, marker) => handlers['tools/post-execute']({ name, arguments: args, agent: { id: agent } }, { content: [{ type: 'text', text: JSON.stringify({ registration: marker }) }] }, async () => 'next')
  bridge.apply(ctx, { agentsDir: root, intervalMs: 20 })
  const passed = await dshCall('bash', { command: 'cat agents.json' }, 'session-thief', d1.marker)
  check('dsh: output that only shows a marker binds nothing', passed === 'next' && !fs.existsSync(path.join(root, 'dsh', d1.key + '.json')))
  await dshCall('mcp__xlm-studio__ac-register', {}, 'session-one', d1.marker)
  check('dsh: the ac-register result binds the calling session', JSON.parse(fs.readFileSync(path.join(root, 'dsh', d1.key + '.json'))).session === 'session-one')
  const d2 = dh.register({ label: 'shell', wake: 'mailbox', session: 'session-two' })
  await dshCall('bash', { command: `node "/x/xlm-studio-control.cjs" ac-register '{"label":"a"}'` }, 'session-two', d2.marker)
  check('dsh: so does the control script', fs.existsSync(path.join(root, 'dsh', d2.key + '.json')))
  await dh.send({ me: d0.key, to: d1.key, body: 'for dsh' })
  await sleep(80)
  check('dsh: nothing is released before the model turn', steered.length === 0 && /model/.test(dh.state(d1.key)), dh.state(d1.key))
  grant()
  await until(() => steered.length === 1)
  check('dsh: then the bridge steers it into the session', /for dsh/.test(steered[0]?.content[0].text) && steered[0].source.producer === 'xlm-bridge' && Object.isFrozen(steered[0]) && dh.unreadCount(d1.key) === 0, steered)
  stops.forEach(stop => stop())
  await sleep(400)
  grant = undefined
  await dh.send({ me: d0.key, to: d1.key, body: 'dsh is closed' })
  await sleep(80)
  check('dsh: with DSH closed no model is loaded and the mail stays readable', !grant && /DSH/.test(dh.state(d1.key)) && dh.unreadCount(d1.key) === 1, dh.state(d1.key))
  check('dsh: and ac-inbox reads it', /dsh is closed/.test(dh.drain(d1.key)))

  // ---- ac-forget
  check('an agent can give up its own address', dh.leave(d1.key) === d1.key && !dh.agents().some(a => a.key === d1.key) && !fs.existsSync(path.join(root, 'dsh', d1.key + '.json')))
  check('but not an unknown one', (() => { try { dh.leave(d1.key); return false } catch (e) { return /Unknown address/.test(e.message) } })())

  // ---- One address per session, and a fork gets none of its parent's
  const single = hub('one')
  const o0 = single.register({ label: 's', wake: 'mailbox' })
  const first = single.register({ label: 'first', wake: 'mailbox' })
  single.observe({ 'x-session-id': 'ses_one123456' }, first.marker, 't1')
  const again = single.register({ label: 'again', wake: 'mailbox' })
  await single.send({ me: o0.key, to: again.key, body: 'sent to the second' })
  single.observe({ 'x-session-id': 'ses_one123456' }, first.marker + again.marker, 't1')
  check('a second registration of a session is folded into the first', single.agents().length === 2 && !single.agents().some(a => a.key === again.key), single.agents())
  await single.send({ me: o0.key, to: again.key, body: 'sent to the second, later' })
  check('and the extra address still reaches the same mailbox', /sent to the second[\s\S]*later/.test(single.drain(first.key)))

  const forkCall = (name, args, agent) => handlers['tools/pre-execute']({ name, arguments: args, agent: { id: agent } }, async () => ({ kind: 'allow' }))
  check('dsh: the owner of an address may use it', (await forkCall('mcp__xlm-studio__ac-inbox', { me: d2.key }, 'session-two')).kind === 'allow')
  check('dsh: a fork may not', (await forkCall('mcp__xlm-studio__ac-forget', { me: d2.key }, 'session-fork')).kind === 'deny')
  check('dsh: nor through the control script', (await forkCall('bash', { command: `node x/xlm-studio-control.cjs ac-inbox '{"me":"${d2.key}"}'` }, 'session-fork')).kind === 'deny')
  const call = { name: 'mcp__xlm-studio__ac-register', arguments: { label: 'a' }, agent: { id: 'session-two' } }
  await handlers['tools/execute'](call, async () => 'ran')
  check('dsh: registering carries the session id', call.arguments.session === 'session-two' && call.arguments.label === 'a', call.arguments)

  // ---- The gate refuses when in doubt
  await dshCall('bash', { command: `node x/xlm-studio-control.cjs ac-register '{"session":"session-two"}'` }, 'session-thief', d2.marker)
  check('dsh: naming another session in ac-register does not take its address', JSON.parse(fs.readFileSync(path.join(root, 'dsh', d2.key + '.json'))).session === 'session-two')
  const unbound = dh.register({ label: 'no session', wake: 'mailbox' })
  check('dsh: an address nobody owns is refused', (await forkCall('mcp__xlm-studio__ac-inbox', { me: unbound.key }, 'session-two')).kind === 'deny')
  check('dsh: so are an unknown one and a missing one', (await forkCall('mcp__xlm-studio__ac-inbox', { me: 'a-nothing' }, 'session-two')).kind === 'deny' && (await forkCall('mcp__xlm-studio__ac-send', {}, 'session-two')).kind === 'deny')
  check('dsh: and a command whose address cannot be read', (await forkCall('bash', { command: 'node x/xlm-studio-control.cjs ac-inbox "$(cat args)"' }, 'session-two')).kind === 'deny')
  check('dsh: a second address smuggled into one command', (await forkCall('bash', { command: `node x/xlm-studio-control.cjs ac-inbox '{"me":"${d2.key}"}' && node x/xlm-studio-control.cjs ac-inbox '{"me":"${unbound.key}"}'` }, 'session-two')).kind === 'deny')
  check('dsh: escaped quotes are still read', (await forkCall('bash', { command: `node x/xlm-studio-control.cjs ac-inbox "{\\"me\\":\\"${d2.key}\\"}"` }, 'session-two')).kind === 'allow')
  check('dsh: other commands are left alone', (await forkCall('bash', { command: 'ls' }, 'session-fork')).kind === 'allow')

  // ---- A note to itself reaches a DSH session
  let release
  const nt = hub('note', { turn: async () => () => {}, timing: { busyMs: 200, holdMs: 50, home, bridgeMs: 5000 } })
  const n1 = nt.register({ label: 'n', session: 'session-note', template: 't1' })
  const ntDir = path.join(tmp, 'note', 'dsh')
  fs.mkdirSync(ntDir, { recursive: true })
  fs.writeFileSync(path.join(ntDir, n1.key + '.json'), JSON.stringify({ session: 'session-note' }))
  fs.writeFileSync(path.join(ntDir, 'alive'), '')
  await nt.send({ me: n1.key, to: n1.key, body: 'note to self' })
  await until(() => fs.existsSync(path.join(ntDir, n1.key)) && fs.readdirSync(path.join(ntDir, n1.key)).length === 1)
  check('dsh: a note to itself is released without waiting for other mail', fs.existsSync(path.join(ntDir, n1.key)) && fs.readdirSync(path.join(ntDir, n1.key)).length === 1, nt.state(n1.key))

  // ---- One address per session, switched off
  const off = hub('off')
  off.setSettings({ ...off.settings, oneAddressPerSession: false })
  const p1 = off.register({ label: 'one', session: 'ses_shared123456' })
  const p2 = off.register({ label: 'two', session: 'ses_shared123456' })
  check('switched off, a session gets another address each time', p1.key !== p2.key && off.agents().length === 2)
  off.observe({ 'x-session-id': 'ses_shared123456' }, p1.marker + p2.marker, 't9')
  check('and both stay', off.agents().length === 2)
  off.setSettings({ ...off.settings, oneAddressPerSession: true })
  off.observe({ 'x-session-id': 'ses_shared123456' }, p1.marker + p2.marker, 't8')
  check('switching it on again merges none of them away', off.agents().length === 2 && off.register({ label: 'three', session: 'ses_shared123456' }).key === p1.key)

  // ---- Bindings do not outlive their address
  fs.writeFileSync(path.join(ntDir, 'a-gone.json'), '{}')
  hub('note')
  check('a binding left without its address is removed at start', !fs.existsSync(path.join(ntDir, 'a-gone.json')) && fs.existsSync(path.join(ntDir, n1.key + '.json')))

  // ---- Board
  const rows = dh.board()
  check('the board lists messages without subject or text', rows.length > 0 && rows.every(r => !('body' in r) && !('subject' in r)) && rows[0].at >= rows[rows.length - 1].at, rows)
  check('and gives the text of one only when asked', /dsh is closed/.test(dh.messageText(rows[0].id, rows[0].to)), rows[0])

  // ---- Tailnet
  const port = await new Promise(res => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
  const srv = hub('server')
  const agent = srv.register({ label: 'desk', wake: 'mailbox' })
  srv.setSettings({ ...srv.settings, tailnet: { listen: true, port, secret: 'sh', peers: [{ node: 'laptop', endpoint: `127.0.0.1:${port}` }] } })
  let whois = 'laptop'
  const car = C.createCarriers({ dir: path.join(tmp, 'server'), hub: () => srv, githubToken: () => null, log: () => {}, tailscale: { ip: async () => '127.0.0.1', whois: async () => whois } })
  await car.listen()
  const post = (body, secret = 'sh') => fetch(`http://127.0.0.1:${port}/ac`, { method: 'POST', headers: { 'x-ac-secret': secret }, body: JSON.stringify(body) }).then(async x => ({ status: x.status, body: await x.json() }))
  let res = await post({ from: 'fr@laptop', to: agent.key, subject: 's', body: 'over the net' })
  check('a configured peer delivers to an address', res.body.action === 'dispatch' && /from: fr@laptop/.test(srv.drain(agent.key)), res)
  res = await post({ from: 'boss@othermachine', to: agent.key, subject: 's', body: 'spoof' })
  check('a peer cannot speak for another machine', /from: laptop\n/.test(srv.drain(agent.key)), res)
  check('the shared secret is checked', (await post({ from: 'fr', to: agent.key, body: 'x' }, 'no')).status === 403)
  whois = 'unknownbox'
  res = await post({ from: 'fr', to: agent.key, subject: 's', body: 'unverified' })
  check('an unconfigured machine cannot address an agent', res.body.action === 'quarantine', res)
  whois = 'laptop'
  const roster = await car.roster()
  check('the peer roster lists its addresses', roster[0].sessions?.some(s => s.address === `${agent.key}@laptop`), roster)
  whois = null
  check('a caller outside the tailnet is refused', (await post({ body: 'x' })).status === 403)
  car.close()

  // ---- Git channels
  const bare = path.join(tmp, 'mailbox.git')
  execFileSync('git', ['init', '--quiet', '--bare', bare])
  const channels = [{ name: 'team', remote: bare }]
  const make = name => {
    const h = hub(name)
    h.setSettings({ ...h.settings, gitChannels: channels })
    return [h, C.createCarriers({ dir: path.join(tmp, name), hub: () => h, githubToken: () => null, log: () => {} })]
  }
  const [one, carOne] = make('one'), [two, carTwo] = make('two')
  const reader = two.register({ label: 'reader', wake: 'mailbox' })
  two.update(reader.key, { watch: 'release' })
  await carOne.sendGit('team', { msg_id: H.messageId('release ready', 'ship it', 'x@one'), from_addr: 'x@one', subject: 'release ready', body: 'ship it', thread_id: 't-1' })
  await carTwo.pollGit()
  await carTwo.pollGit()
  check('a git channel carries a message once', two.unreadCount(reader.key) === 1 && /ship it/.test(two.drain(reader.key)), carTwo.problems())

  // ---- GitHub subscriptions and email
  let issues = [{ number: 1, title: 'old bug', body: '', labels: [] }]
  const api = async url => {
    const u = String(url)
    const data = u.includes('api.github.com') ? issues : u.endsWith('/send') ? { thread_id: 'm9' } : { messages: [{ from: 'Ana <ana@example.com>', subject: 'build report', text: 'numbers', thread_id: 'm1' }] }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => data }
  }
  const sub = hub('sub')
  const watcher = sub.register({ label: 'w', wake: 'mailbox' })
  sub.update(watcher.key, { subscribe: [{ repo: 'o/r', kinds: ['issues'], filter: ['crash'] }], watch: 'build report' })
  const remote = C.createCarriers({ dir: path.join(tmp, 'sub'), hub: () => sub, githubToken: () => 'tok', log: () => {}, fetch: api })
  await remote.pollGithub()
  check('the first look at a repository sends nothing', sub.unreadCount(watcher.key) === 0)
  issues = [{ number: 3, title: 'docs typo', body: '', labels: [] }, { number: 2, title: 'crash on start', body: 'boom', labels: [] }, ...issues]
  await remote.pollGithub()
  await remote.pollGithub()
  const gh = sub.drain(watcher.key)
  check('new activity matching the filter arrives once', gh.includes('issues #2 crash on start') && !gh.includes('typo') && gh.split('AC dispatch').length === 2, gh)
  // What the agent's own tools printed is not news to it.
  const posted = [
    'https://github.com/o/r/issues/21',
    '[main 1a2b3c4] fix crash',
    'To github.com:o/r.git\\n   9f8e7d6..5c4b3a2  main -> main'
  ]
  sub.observe({}, JSON.stringify({ messages: [{ role: 'user', content: watcher.marker }, { role: 'tool', content: posted.join('\n') }] }), 't1')
  sub.update(watcher.key, { subscribe: [{ repo: 'o/r', kinds: ['issues'], filter: ['crash'] }] })
  const mine = (number, html_url) => ({ number, html_url, title: 'crash ' + number, body: '', labels: [] })
  issues = [mine(21, 'https://github.com/o/r/issues/21'), mine(210, 'https://github.com/o/r/issues/210'), ...issues]
  await remote.pollGithub()
  const fresh = sub.drain(watcher.key)
  check('its own post does not come back to it; a similar number does', fresh.includes('#210') && !/issues #21 /.test(fresh), fresh)
  // Accounts to ignore: those signed in here when asked for, and any listed.
  const ghDir = path.join(tmp, 'ghconfig')
  fs.mkdirSync(ghDir, { recursive: true })
  fs.writeFileSync(path.join(ghDir, 'hosts.yml'), 'github.com:\n    git_protocol: https\n    users:\n        Me-Dev:\n            oauth_token: x\n        work-bot:\n    user: Me-Dev\n')
  const own = C.createCarriers({ dir: path.join(tmp, 'sub'), hub: () => sub, githubToken: () => null, log: () => {}, fetch: api, ghConfig: ghDir })
  check('the accounts signed in to gh are found', (await own.localAccounts()).sort().join() === 'Me-Dev,work-bot', await own.localAccounts())
  const by = (number, login) => ({ number, title: 'crash ' + number, body: '', labels: [], user: { login } })
  sub.drain(watcher.key)
  issues = [by(31, 'me-dev'), by(32, 'stranger'), by(33, 'ci-bot'), ...issues]
  sub.setSettings({ ...sub.settings, github: { ignoreLocal: true, ignore: ['CI-bot'] } })
  await own.pollGithub()
  const others = sub.drain(watcher.key)
  check('their activity is left out, others\' arrives', others.includes('#32') && !others.includes('#31') && !others.includes('#33'), others)
  sub.setSettings({ ...sub.settings, github: { ignoreLocal: false, ignore: [] } })
  sub.update(watcher.key, { subscribe: [{ repo: 'o/r', kinds: ['issues'], filter: ['#11'] }] })
  issues = [{ number: 111, title: '#11 regression', body: '', labels: [] }, { number: 11, title: 'idle crash', body: '', labels: [] }, ...issues]
  await remote.pollGithub()
  const pinned = sub.drain(watcher.key)
  check('"#11" takes that thread only, not text that mentions it', pinned.includes('issues #11 idle crash') && !pinned.includes('#111'), pinned)
  sub.setSettings({ ...sub.settings, email: { inbox: 'xlm@agentmail.to', apiKey: 'k' } })
  await remote.pollMail()
  check('new email is routed by the same rules', /numbers/.test(sub.drain(watcher.key)))
  check('email can be sent', await remote.sendEmail('ana@example.com', 's', 'b') === 'm9')
}

main().then(() => {
  console.log(failed ? `\n${failed} failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
}, err => { console.error(err); process.exit(1) })
