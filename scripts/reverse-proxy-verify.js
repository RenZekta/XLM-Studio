// Verifies the reverse proxy: which Template a requested name picks (src/shared/reverseProxy.ts), what is
// measured from a response (requestMeter.ts), and the server itself (src/main/reverseProxy.ts) against
// stand-in engines.
//
// The queue's ordering, wait, sole run and memory rules are checked through the server too, with each
// stand-in engine taking a slot of a pretend graphics card.
//
//   node scripts/reverse-proxy-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-verify-'))
function load(file) {
  const out = path.join(tmp, file.replace(/[^a-z]/gi, '_') + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, file)], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
  return require(out)
}
const R = load('src/shared/reverseProxy.ts')
const M = load('src/shared/requestMeter.ts')
const P = load('src/main/reverseProxy.ts')
const Mem = load('src/main/modelMemory.ts')

let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''}`)
  if (!ok) failed++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- Names
const tpl = (name, over = {}) => ({ id: name, name, modelId: name, modelPath: `/m/${name}.gguf`, main: false, ...over })
const list = [
  tpl('Qwen3.6 35B', { modelPath: '/m/Qwen3.6-35B-A3B-Q4_K_M.gguf', main: true }),
  tpl('Gemma 4 12B', { modelPath: '/m/gemma-4-12b-it-Q6_K.gguf' }),
  tpl('Fast coder', { modelPath: '/m/Qwen3.5-9B-Q8_0.gguf' })
]
const route = (requested, running = null, templates = list, handover) => R.decideRoute({ requested, running, templates, port: 1234, handover })

check('an exact name picks its Template', route('Gemma 4 12B', 'Fast coder').target === 'Gemma 4 12B')
check('a provider prefix is ignored', route('xlm-studio/Fast coder').target === 'Fast coder')
check('case is ignored when unambiguous', route('fast CODER').target === 'Fast coder')
check('one match is that model', route('gemma', 'Fast coder').target === 'Gemma 4 12B')
check('a generic id matches through the model file', route('qwen3.6-35b', 'Fast coder').target === 'Qwen3.6 35B')
check('several matches keep the running model', route('qwen', 'Gemma 4 12B').target === 'Gemma 4 12B')
check('no match keeps the running model', route('gpt-4o', 'Fast coder').via === 'running')
check('"gpt-4" does not match Gemma 4', R.findMatches('gpt-4', list).length === 0, R.findMatches('gpt-4', list))
const fallback = route('gpt-4o')
check('nothing running: the Main Template, with a warning', fallback.via === 'main' && fallback.target === 'Qwen3.6 35B' && /No Template matches/.test(fallback.warning), fallback)
check('several matches and nothing running: the Main Template', route('qwen').via === 'main')
check('no model named: the Main Template', route(null).via === 'main')
check('no Main Template: an error that lists the names', /Templates on this port: Gemma 4 12B/.test(route('x-model', null, [list[1], list[2]]).error))
const handover = { from: new Set(['Fast coder']), to: 'Gemma 4 12B' }
check('an agent\'s switch keeps serving the old name', route('Fast coder', 'Gemma 4 12B', list, handover).target === 'Gemma 4 12B')
check('the handover ends with the model', route('Fast coder', null, list, handover).target === 'Fast coder')

// ---- Measuring
const meter = (type, chunks, start = 1000) => {
  const m = new M.ResponseMeter(type, start)
  chunks.forEach(([at, text]) => m.push(Buffer.from(text), at))
  return m.finish()
}
const timings = { cache_n: 100, prompt_n: 20, prompt_ms: 10, prompt_per_second: 2000, predicted_n: 5, predicted_ms: 100, predicted_per_second: 50, draft_n: 4, draft_n_accepted: 3 }
const sse = e => `data: ${JSON.stringify(e)}\n\n`
const delta = content => sse({ choices: [{ delta: { content } }] })
let got = meter('text/event-stream', [[1200, delta('a').slice(0, 9)], [1250, delta('a').slice(9)], [1400, delta('b')], [1500, sse({ choices: [{ delta: {} }], timings }) + 'data: [DONE]\n\n']])
check('stream: the engine\'s timings, split across chunks', got.exact && got.promptTokens === 120 && got.cachedTokens === 100 && got.genTps === 50 && got.draftAccepted === 3 && got.ttftMs === 250, got)
got = meter('application/json', [[1100, JSON.stringify({ choices: [], timings })]])
check('plain JSON: the engine\'s timings', got.exact && got.outputTokens === 5 && got.prefillTps === 2000 && got.ttftMs === null, got)
got = meter('text/event-stream', [[1500, delta('a')], [1600, delta('b')], [2500, delta('c') + sse({ usage: { prompt_tokens: 50, completion_tokens: 11 } })]])
check('no timings: speeds from the clock, marked as such', !got.exact && got.prefillTps === 100 && got.genTps === 10, got)
const opening = [{ role: 'system', content: 's' }, { role: 'user', content: 'task' }]
const ask = extra => M.conversationOf(Buffer.from(JSON.stringify({ messages: [...opening, ...extra], tools: [{}] })))
check('a conversation is recognised as it grows', ask([]).conversation === ask([{ role: 'assistant', content: 'x' }]).conversation && ask([]).offeredTools && !M.conversationOf(Buffer.from('{"messages":[]}')).offeredTools)
const calls = (type, text) => meter(type, [[1100, text]]).calledTools
check('a tool call is seen in every answer format', calls('text/event-stream', sse({ choices: [{ delta: { tool_calls: [{}] } }] })) &&
  calls('application/json', JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: {} }] })) &&
  calls('text/event-stream', sse({ type: 'content_block_start', content_block: { type: 'tool_use' } })) &&
  calls('text/event-stream', sse({ type: 'response.output_item.done', item: { type: 'function_call' } })) &&
  !calls('application/json', JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'done' } }] })))
check('the model is read from JSON and from a form', M.requestModel('application/json', Buffer.from('{"model":"A"}')) === 'A' &&
  M.requestModel('multipart/form-data; boundary=x', Buffer.from('--x\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper\r\n--x--')) === 'whisper')
check('inference paths', ['/v1/chat/completions', '/completion', '/v1/messages', '/v1/responses', '/embeddings'].every(M.isInferencePath) && !['/props', '/slots/0', '/models/load', '/health'].some(M.isInferencePath))

// ---- Memory
const GB = 1024 ** 3
const model = { signature: 's', weightsBytes: 4 * GB, contextSize: 8192, cpuOnly: false, estimable: true }
const card = free => ({ vram: { freeMB: free, totalMB: 24000 }, ram: { freeMB: 64000, totalMB: 65536 } })
const need = Mem.estimateNeed(model, null)
check('need: weights, context and overhead', need.vramMB > 4096 && need.vramMB < 7000, need)
check('a model that fits the free VRAM', Mem.fitsIn(need, card(16000)).ok)
check('one that does not', Mem.fitsIn(need, card(3000)).short === 'vram')
const cpu = Mem.estimateNeed({ ...model, cpuOnly: true }, null)
check('a CPU model does not compete for VRAM', Mem.fitsIn(cpu, card(100)).ok && cpu.vramMB === 0, cpu)
check('unified memory counts everything as RAM', Mem.fitsIn(need, { vram: null, ram: { freeMB: 3000, totalMB: 16000 } }).short === 'ram')
check('an unmeasured streaming engine is never assumed to fit', !Mem.fitsIn(Mem.estimateNeed({ ...model, estimable: false }, null), card(20000)).ok)
check('a measured load replaces the estimate', Mem.estimateNeed(model, { vramMB: 9000, ramMB: 700 }).vramMB === 9000)

// ---- The server
const freePort = () => new Promise(r => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })

async function main() {
  const port = await freePort()
  const names = ['Alpha', 'Beta', 'Gamma']
  const templates = names.map((name, i) => ({ ...tpl(name), id: name, port, lan: false, host: '127.0.0.1', keys: [], main: i === 0 }))
  const engines = new Map()   // id -> { server, byQueue }, in the order started
  const cpuOnly = new Set()
  let slots = 1               // graphics memory, in models
  let soleRun = false
  const events = []
  const tracked = []
  const held = []
  const onGpu = () => [...engines.keys()].filter(id => !cpuOnly.has(id)).length

  // An engine that answers like llama-server, under its own name.
  async function engine(name) {
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        if (req.url === '/v1/models') return res.end(JSON.stringify({ object: 'list', data: [{ id: name, meta: { n_ctx: 2048 } }] }))
        if (req.url === '/props') return res.end(JSON.stringify({ name, host: req.headers.host, origin: req.headers.origin ?? null }))
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(delta(name))
          held.push(() => res.end(sse({ choices: [], timings })))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ engine: name, timings }))
      })
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    return server
  }
  const start = async (id, byQueue) => { events.push('start ' + id); await sleep(30); engines.set(id, { server: await engine(id), byQueue }) }
  const stop = async id => {
    events.push('stop ' + id)
    const e = engines.get(id)
    engines.delete(id)
    e.server.closeAllConnections(); e.server.close()
  }

  const proxy = P.createReverseProxy({
    enabled: async () => true,
    templates: async () => templates,
    running: () => [...engines].map(([id, e]) => ({ id, name: id, port, enginePort: e.server.address().port, proxied: true, byQueue: e.byQueue, ready: true })),
    starting: () => undefined,
    start: async id => { await start(id, true); return { success: true } },
    stop,
    ready: async () => {},
    fits: async id => (cpuOnly.has(id) || onGpu() < slots ? { ok: true } : { ok: false, short: 'vram' }),
    uses: (id, tier) => tier === 'vram' && !cpuOnly.has(id),
    soleRun: async () => soleRun,
    describe: id => ({ name: id, port }),
    track: id => info => ({ progress: () => {}, done: result => tracked.push({ id, ...info, ...result }) }),
    log: (_id, message, warn) => { if (warn) events.push('warn ' + message) }
  }, { first: 1000, idle: 500, max: 5000, settle: 80 })
  const queue = proxy.queue
  await proxy.sync()
  check('the Templates\' port is held before anything runs', proxy.status().ports.includes(port), proxy.status())

  const call = (pathName, { method = 'GET', body, headers = {}, signal } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, method, headers, agent: false, signal }, res => {
      let data = ''
      res.on('data', c => { data += c })
      res.on('end', () => { let parsed = data; try { parsed = JSON.parse(data) } catch {} resolve({ status: res.statusCode, body: parsed, headers: res.headers }) })
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
  const chat = (model, extra = {}) => call('/v1/chat/completions', { method: 'POST', body: { model, messages: [], ...extra.body }, headers: { 'content-type': 'application/json', ...extra.headers }, signal: extra.signal })
  // Records when a request is answered, without waiting for it.
  const later = (model, extra) => {
    const x = { done: false }
    x.promise = chat(model, extra).then(r => { x.done = true; x.answer = r; return r }, err => { x.done = true; x.error = err })
    return x
  }
  const reset = async () => { queue.releaseWait({ restore: false }); for (const id of [...engines.keys()]) await stop(id); queue.changed(); events.length = 0 }

  // -- One model at a time fits
  let r = await call('/v1/models')
  check('idle: every Template of the port is listed', r.body.data.map(m => m.id).join() === 'Alpha,Beta,Gamma', r.body)
  check('idle: healthy', (await call('/health')).status === 200)
  r = await call('/', { headers: { accept: 'text/html' } })
  check('idle: a browser gets a page naming the Templates', r.status === 200 && /Alpha, Beta, Gamma/.test(r.body), r)

  r = await chat('gpt-4o')
  check('generic name, nothing running: the Main Template and a warning', r.body.engine === 'Alpha' && events.some(e => e.startsWith('warn No Template matches')), events)
  events.length = 0
  r = await chat('Beta')
  check('an exact name switches', r.body.engine === 'Beta' && events.join() === 'stop Alpha,start Beta', events)
  events.length = 0
  r = await chat('gpt-4o')
  check('generic name keeps the running model', r.body.engine === 'Beta' && events.length === 0, events)
  await sleep(20)
  check('requests are measured, with how they were routed', tracked.length === 3 && tracked[2].via === 'running' && tracked[2].exact, tracked[2])

  r = await call('/v1/models')
  check('running: its own entry first and whole, then the others', r.body.data[0].id === 'Beta' && r.body.data[0].meta.n_ctx === 2048 && r.body.data[1].id === 'Alpha', r.body)
  r = await call('/props', { headers: { host: `localhost:${port}`, origin: `http://localhost:${port}` } })
  check('the engine sees Host and Origin agree on its own port', r.body.origin === `http://${r.body.host}` && r.body.host === `localhost:${engines.get('Beta').server.address().port}`, r.body)

  events.length = 0
  const streaming = later('Beta', { body: { stream: true } })
  await sleep(50)
  const next = later('Alpha')
  await sleep(100)
  check('a switch waits while the running model answers', events.length === 0 && !next.done, events)
  held.shift()()
  await Promise.all([streaming.promise, next.promise])
  check('the answer arrives whole, then the switch happens', /timings/.test(streaming.answer.body) && next.answer.body.engine === 'Alpha' && events.join() === 'stop Beta,start Alpha', events)

  events.length = 0
  const both = await Promise.all([chat('Beta'), chat('Alpha'), chat('Beta')])
  check('concurrent requests each reach the model they named', both.map(x => x.body.engine).join() === 'Beta,Alpha,Beta', both.map(x => x.body))

  // -- Order of receiving
  await reset()
  await chat('Alpha')
  const busy = later('Alpha', { body: { stream: true } })
  await sleep(50)
  const b = later('Beta'), a2 = later('Alpha')
  await sleep(100)
  check('a later request for the loaded model queues behind a switch', !b.done && !a2.done, [b.done, a2.done])
  events.length = 0
  held.shift()()
  await Promise.all([busy.promise, b.promise, a2.promise])
  check('they are served in the order received', events.join() === 'stop Alpha,start Beta,stop Beta,start Alpha', events)

  // -- A request that gives up while queued
  const busy2 = later('Alpha', { body: { stream: true } })
  await sleep(50)
  const gone = new AbortController()
  const quitter = later('Beta', { signal: gone.signal })
  await sleep(50)
  gone.abort()
  await sleep(50)
  events.length = 0
  held.shift()()
  await busy2.promise
  await sleep(100)
  check('a request that left loads nothing', events.length === 0, events)

  // -- The answer that sends `wait`
  await reset()
  await chat('Alpha')
  const turn = later('Alpha', { body: { stream: true } })
  await sleep(50)
  const queued = later('Beta')
  await sleep(50)
  events.length = 0
  held.shift()()
  await turn.promise
  await sleep(20)
  queue.startWait({ template: 'Alpha' })      // what the answer asked the harness to do
  await sleep(200)
  check('a wait sent right after an answer keeps the model loaded', events.length === 0 && engines.has('Alpha') && !queued.done, events)
  queue.releaseWait()
  await queued.promise
  check('and the queued request runs once it is released and idle', queued.answer.body.engine === 'Beta', events)

  // -- `wait` with sole run while a switch is under way
  await reset()
  slots = 2
  await chat('Alpha'); await chat('Beta')
  slots = 1
  const long = later('Alpha', { body: { stream: true } })
  await sleep(50)
  const third = later('Gamma')                 // waits for Alpha to make room
  await sleep(200)
  queue.startWait({ template: 'Alpha', soleRun: true })
  held.shift()(); await long.promise
  await sleep(300)
  check('wait with sole run leaves only the job\'s model, even mid-switch', [...engines.keys()].join() === 'Alpha' && !third.done, [...engines.keys()])
  queue.releaseWait({ restore: false })
  await third.promise

  // -- Both fit
  await reset()
  slots = 2
  await chat('Alpha')
  const work = later('Alpha', { body: { stream: true } })
  await sleep(50)
  events.length = 0
  r = await chat('Beta')
  check('a second model that fits loads beside a busy one', r.body.engine === 'Beta' && events.join() === 'start Beta' && !work.done && engines.size === 2, events)
  held.shift()(); await work.promise
  r = await chat('gpt-4o')
  check('a generic name goes to the model that was there first', r.body.engine === 'Alpha', r.body)
  events.length = 0
  await chat('Beta')
  r = await chat('Gamma')
  check('a third stops only the least recently used', r.body.engine === 'Gamma' && events.join() === 'stop Alpha,start Gamma', events)

  // -- CPU models do not compete for graphics memory
  await reset()
  slots = 1
  cpuOnly.add('Gamma')
  await chat('Alpha')
  events.length = 0
  await chat('Gamma')
  check('a CPU-only model loads beside one that fills the card', events.join() === 'start Gamma' && engines.size === 2, events)
  cpuOnly.clear()

  // -- Sole run
  await reset()
  slots = 3
  await chat('Alpha'); await chat('Beta')
  soleRun = true
  events.length = 0
  await queue.trim('Beta')
  check('switching sole run on stops the other loaded models', events.join() === 'stop Alpha' && engines.size === 1, events)
  events.length = 0
  await chat('Gamma')
  check('with sole run nothing loads side by side', events.join() === 'stop Beta,start Gamma', events)
  soleRun = false

  // -- Wait
  await reset()
  slots = 3
  await chat('Alpha')
  queue.startWait({ template: 'Alpha', soleRun: true })
  await stop('Alpha'); queue.changed()          // the test job unloads its own model
  events.length = 0
  const writer = later('Beta'), wake = later('Alpha')
  await sleep(150)
  check('during a wait nothing loads', events.length === 0 && !writer.done && !wake.done && queue.status().queued === 2, [events, queue.status()])
  await start('Gamma', false)                   // and loads what it tests by hand
  queue.changed()
  r = await chat('Gamma')
  check('a request naming the model the job loaded is served', r.body.engine === 'Gamma')
  const vague = later('gpt-4o')
  await sleep(80)
  check('a generic request waits', !vague.done)
  await stop('Gamma'); queue.changed()
  slots = 1                                    // no longer room for both
  events.length = 0
  queue.releaseWait()
  await Promise.all([wake.promise, vague.promise])
  await sleep(100)
  check('after release the Template from before the wait goes first', events[0] === 'start Alpha' && wake.answer.body.engine === 'Alpha', events)
  check('and keeps its turn while it may still send requests', !writer.done && !events.includes('start Beta'), events)
  r = await chat('Alpha')
  check('its follow-up is served without a reload', r.body.engine === 'Alpha' && !events.includes('stop Alpha'), events)

  // -- Priority ends once it has been idle
  await reset()
  const quick = load('src/main/modelQueue.ts').createModelQueue
  const running = []
  const q = quick({
    running: () => running, starting: () => undefined,
    start: async id => { running.push({ id, name: id, port: 1, ready: true, byQueue: true }); return { success: true } },
    stop: async id => { running.splice(running.findIndex(m => m.id === id), 1) },
    ready: async () => {}, fits: async () => (running.length ? { ok: false, short: 'vram' } : { ok: true }), uses: () => true,
    soleRun: async () => false, describe: id => ({ name: id, port: 1 }), log: () => {}
  }, { first: 300, idle: 200, max: 2000, settle: 0 })
  const ask = id => q.acquire(1, () => ({ target: id, via: 'name' }), () => {})
  ;(await ask('A')).release()
  q.startWait({})
  let gotB = null
  const pB = ask('B').then(g => { gotB = g; g.release() })
  q.releaseWait()
  await sleep(120)
  check('the queued model is held back right after release', gotB === null && running.map(m => m.id).join() === 'A')
  await Promise.race([pB, sleep(2000)])
  check('and loads once the priority has idled out', gotB?.id === 'B' && running.map(m => m.id).join() === 'B', running)
  q.close()

  // -- Wake-ups and idle unloading
  const models = []
  let limit = 0
  const q2 = quick({
    running: () => models, starting: () => undefined,
    start: async id => { models.push({ id, name: id, port: 1, ready: true, byQueue: true }); return { success: true } },
    stop: async id => { models.splice(models.findIndex(m => m.id === id), 1) },
    ready: async () => {}, fits: async () => ({ ok: true }), uses: () => true,
    soleRun: async () => false, describe: id => ({ name: id, port: 1 }), log: () => {},
    idleLimitMs: async () => limit
  }, { first: 100, idle: 100, max: 500, settle: 0, idleCheck: 20 })
  const request = (id, wake) => q2.acquire(1, () => ({ target: id, via: 'name' }), () => {}, wake)
  ;(await request('A')).release()
  q2.startWait({})
  let woken = null
  const waking = request('A', true).then(g => { woken = g })
  await sleep(60)
  check('during a wait nobody is woken, even with the model loaded', woken === null)
  q2.releaseWait()
  await waking
  check('the wake goes ahead afterwards', woken?.id === 'A')
  models.push({ id: 'mine', name: 'mine', port: 2, ready: true, byQueue: false })
  limit = 150
  await sleep(400)
  check('a model in use is not unloaded', models.some(m => m.id === 'A'))
  woken.release()
  await sleep(60)
  check('nor one idle for less than the limit', models.some(m => m.id === 'A'))
  await sleep(400)
  check('a model loaded on request is unloaded once idle; one started by hand stays', models.map(m => m.id).join() === 'mine', models)
  q2.close()

  // -- A model in use keeps its turn
  {
    const loaded = []
    const q3 = quick({
      running: () => loaded, starting: () => undefined,
      start: async id => { loaded.push({ id, name: id, port: 1, ready: true, byQueue: true }); return { success: true } },
      stop: async id => { loaded.splice(loaded.findIndex(m => m.id === id), 1) },
      ready: async () => {}, fits: async () => (loaded.length ? { ok: false, short: 'vram' } : { ok: true }), uses: () => true,
      soleRun: async () => false, describe: id => ({ name: id, port: 1 }), log: () => {},
      queueTimeoutMs: async () => 500
    }, { first: 100, idle: 100, max: 500, settle: 0, finished: 100 })
    const ask = id => q3.acquire(1, () => ({ target: id, via: 'name' }), () => {})
    const answer = (grant, calledTools, offeredTools = true, conversation = 'c1') => {
      q3.note(grant.id, { conversation, offeredTools, calledTools, aborted: false })
      grant.release()
    }
    const now = () => loaded.map(m => m.id).join()
    const queued = () => { const x = { grant: null }; x.promise = ask('B').then(g => { x.grant = g }); return x }

    answer(await ask('A'), true)
    let b = queued()
    await sleep(300)
    check('a queued model waits while the running one is between tool calls', !b.grant && now() === 'A', now())
    const one = await ask('A'), two = await ask('A')
    check('its own requests run side by side meanwhile', one.id === 'A' && two.id === 'A')
    answer(one, true)
    await sleep(700)
    check('a request still running is never cut off', !b.grant && now() === 'A', now())
    answer(two, true)
    await sleep(300)
    check('each request starts the timeout again', !b.grant && now() === 'A', now())
    check('and the status says whose turn it is', q3.status().blockedBy === 'A', q3.status())
    await b.promise
    check('after the timeout the queued model loads', now() === 'B', now())
    answer(b.grant, false)

    await sleep(200)
    answer(await ask('A'), true)
    b = queued()
    await sleep(50)
    let a = await ask('A')
    answer(a, false)
    answer(await ask('A'), false, false, 'title')
    await sleep(250)
    check('a final answer gives the turn up early, side requests included', !!b.grant && now() === 'B', now())
    answer(b.grant, false)

    await sleep(200)
    answer(await ask('A'), true)
    answer(await ask('A'), false, true, 'helper')
    b = queued()
    await sleep(250)
    check('but not while another of its conversations waits on a tool', !b.grant && now() === 'A', now())
    q3.skipTurn()
    await sleep(60)
    check('"Switch now" lets the queue go on', !!b.grant && now() === 'B', now())
    b.grant.release()
    q3.close()
  }

  // -- Who may switch
  await reset()
  slots = 1
  await chat('Beta')
  events.length = 0
  r = await chat('Alpha', { headers: { origin: 'https://example.com' } })
  check('a web page cannot switch models', r.body.engine === 'Beta' && events.length === 0, r.body)
  await chat('Alpha', { headers: { host: `attacker.example:${port}` } })
  check('nor can a name pointed at 127.0.0.1', events.length === 0, events)
  r = await chat('Alpha', { headers: { origin: 'moz-extension://abc' } })
  check('a browser extension can', r.body.engine === 'Alpha', r.body)

  events.length = 0
  templates.forEach(t => { t.keys = ['secret'] })
  await sleep(1100)
  r = await chat('Beta')
  check('a switch needs the API key', r.status === 401 && events.length === 0, r)
  r = await chat('Beta', { headers: { authorization: 'Bearer secret' } })
  check('and works with it', r.body.engine === 'Beta', r.body)

  proxy.handover(port, ['Alpha'], 'Beta')
  events.length = 0
  r = await chat('Alpha', { headers: { 'x-api-key': 'secret' } })
  check('after an agent\'s switch the old name stays on the new model', r.body.engine === 'Beta' && events.length === 0, events)
  proxy.forget('Beta')
  r = await chat('Alpha', { headers: { 'x-api-key': 'secret' } })
  check('stopping it by hand ends that', r.body.engine === 'Alpha', r.body)

  const blocker = http.createServer()
  const taken = await freePort()
  await new Promise(res => blocker.listen(taken, '127.0.0.1', res))
  check('a port held by another program is reported', (await proxy.claim(taken, '127.0.0.1')) === 'used by another program')
  blocker.close()

  await reset()
  proxy.close()
}

main().then(() => {
  console.log(failed ? `\n${failed} failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
}, err => { console.error(err); process.exit(1) })
