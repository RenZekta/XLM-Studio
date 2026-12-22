// Runs a build of the app under Xvfb with fake data and drives it through the DevTools protocol, so two builds
// can be compared on the same interactions. Needs: Xvfb, Node 22, `pip install gguf numpy`, and the Electron
// binary in the tree's node_modules (node node_modules/electron/install.js). See README.md.

const { spawn, execSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const DISPLAY = process.env.RIG_DISPLAY || ':99'
let xvfb = null

async function startX() {
  if (xvfb) return
  try { fs.rmSync(`/tmp/.X${DISPLAY.slice(1)}-lock`, { force: true }) } catch { /* no stale lock */ }
  xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', '1600x1000x24'], { stdio: 'ignore' })
  await sleep(1200)
}
function stopX() { if (xvfb) { xvfb.kill(); xvfb = null } }

// The fake models and engine, written once per machine.
function dataDir() {
  const dir = path.join(os.tmpdir(), 'xlm-ui-rig-data')
  if (!fs.existsSync(path.join(dir, 'engines'))) execSync(`python3 ${JSON.stringify(path.join(__dirname, 'fake-data.py'))} ${JSON.stringify(dir)}`)
  return dir
}

// A Template file; '/__RUN__' in a path stands for the run folder.
const tpl = (id, name, args = {}, extra = {}) => ({
  id, name, modelPath: '/__RUN__/models/Qwen3-30B-A3B/Qwen3-30B-A3B-Q4_K_M.gguf', serverPort: 8080, args,
  backendVersion: 'b9000', backendKey: 'llama.cpp', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra
})

// Starts the app built in `tree` (out/main/index.js) in a fresh copy of the fake data and connects to its window.
// `files` maps paths inside the app folder to objects written as JSON, such as a custom engine card.
async function launch(tree, templates, port = 9222, files = {}) {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'xlm-run-'))
  execSync(`cp -r ${JSON.stringify(dataDir())}/. ${JSON.stringify(run)}/`)
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(run, rel)), { recursive: true })
    fs.writeFileSync(path.join(run, rel), JSON.stringify(body, null, 2))
  }
  for (const t of templates) {
    fs.writeFileSync(`${run}/templates/${t.id}.json`, JSON.stringify(t, null, 2).split('/__RUN__').join(run))
  }
  // In dev the app root is the working folder and the built-in cards are read from its resources.
  fs.symlinkSync(`${tree}/resources`, `${run}/resources`)
  fs.copyFileSync(`${tree}/package.json`, `${run}/package.json`)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xlm-home-'))
  const app = spawn(`${tree}/node_modules/electron/dist/electron`, [`${tree}/out/main/index.js`, '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`], {
    cwd: run, env: { ...process.env, DISPLAY, HOME: home, PATH: `${path.join(__dirname, 'bin')}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  app.stdout.on('data', d => { log += d })
  app.stderr.on('data', d => { log += d })
  let targets
  for (let i = 0; i < 60 && !targets?.find(t => t.type === 'page'); i++) {
    await sleep(500)
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json() } catch { /* not up yet */ }
  }
  const page = targets?.find(t => t.type === 'page')
  if (!page) { app.kill('SIGKILL'); throw new Error(`the app did not start:\n${log.slice(-1500)}`) }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => ws.addEventListener('open', r))
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } })
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400))
    return r.result?.result?.value
  }
  // The run and home folders hold a copy of the fake data each; they are removed with the app.
  const stop = () => {
    try { ws.close() } catch { /* closed */ }
    app.kill('SIGKILL')
    for (const d of [run, home]) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* gone */ } }
  }
  return { run, ev, send, log: () => log, stop }
}

// Opens the editor of the only Template, with the first one expanded.
async function openEditor(app) {
  await sleep(4500)
  await app.ev(`document.querySelector('.card-expand-btn').click()`)
  await sleep(3000)
}

const norm = o => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v))

// Snapshots of the widget text, the whole card text and the saved arguments, with run paths and memory figures
// replaced so two builds compare equal.
function snapper(app, widgetExpr, results) {
  return async name => {
    await sleep(1100)
    const clean = t => t.split(app.run).join('<RUN>')
    const text = await app.ev(`(${widgetExpr})?.innerText ?? 'NO WIDGET'`)
    // Memory figures move between runs, and the order of the flags in the command preview follows the order the
    // arguments were first written in, which is not behaviour: both are masked.
    const mask = t => clean(t).replace(/[\d,]+(\.\d+)? ?(GB|MB|GiB)[^\n]*/g, '<MEM>').replace(/^llama-server .*$/m, l => 'llama-server ' + l.split(' --').slice(1).sort().join(' --'))
    const fullRaw = await app.ev(`document.querySelector('.card-expand-btn')?.closest('.model-card')?.innerText ?? document.body.innerText`)
    const file = JSON.parse(fs.readFileSync(`${app.run}/templates/t1.json`, 'utf8'))
    const saved = { ...file.args, __serverPort: file.serverPort }
    results[name] = { text: mask(text), full: mask(fullRaw), args: JSON.parse(clean(JSON.stringify(saved))) }
  }
}

const helpers = (app, widgetExpr) => ({
  click: txt => app.ev(`[...(${widgetExpr}).querySelectorAll('button')].forEach(b => { if (b.innerText.trim() === ${JSON.stringify(txt)}) b.click() })`),
  toggle: () => app.ev(`(${widgetExpr}).querySelector('input[type=checkbox]').click()`),
  rowButton: (selector, label) => app.ev(`[...(${widgetExpr}).querySelectorAll(${JSON.stringify(selector)})].find(r => r.innerText.includes(${JSON.stringify(label)})).querySelector('button').click()`),
  pickOption: txt => app.ev(`(() => { const o = [...document.querySelectorAll('.select-menu-option')].find(o => o.innerText.includes(${JSON.stringify(txt)})); if (!o) return 'no option'; o.click(); return 'ok' })()`),
  typeInto: (selector, value) => app.ev(`(() => { const i = (${widgetExpr}).querySelector(${JSON.stringify(selector)}); if (!i) return 'none'; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); return 'ok' })()`),
  escape: () => { try { execSync(`DISPLAY=${DISPLAY} xdotool key Escape`) } catch { /* no xdotool */ } }
})

module.exports = { sleep, startX, stopX, launch, tpl, openEditor, snapper, helpers, norm }
