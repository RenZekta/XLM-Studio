// Verifies the settings load/save resilience chain by driving the real main-process code
// (src/main/ipc.ts through registerIpcHandlers) with a stubbed electron, against a scratch
// userData folder: a clean load mirrors the file, a corrupt one falls back on the mirror
// instead of the defaults, and a missing one is restored from the mirror too.
//
//   node scripts/settings-resilience-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-resilience-'))
const scratch = path.join(tmp, 'userData')
fs.mkdirSync(scratch, { recursive: true })
process.env.XLM_VERIFY_USER_DATA = scratch

// --- the electron stub the bundle resolves instead of the real electron module ---
const stubPath = path.join(tmp, 'electron-stub.js')
fs.writeFileSync(stubPath, `
const handles = new Map()
globalThis.__HANDLES__ = handles
const data = process.env.XLM_VERIFY_USER_DATA
const noop = () => {}
const asyncNoop = async () => {}
module.exports = {
  app: { getPath: () => data, getUserData: () => data, isPackaged: true, isReady: () => true,
    getVersion: () => '0.0.0', getName: () => 'xlm-studio', getAppPath: () => data,
    whenReady: () => Promise.resolve(), on: noop, once: noop, quit: noop,
    setLoginItemSettings: noop, relaunch: noop, hide: noop, show: noop },
  ipcMain: { handle: (name, fn) => handles.set(name, fn), on: noop, removeHandler: noop, removeAllHandlers: noop },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null, getWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 0 }),
    showError: noop },
  shell: { openExternal: asyncNoop, showItemInFolder: noop, openPath: async () => '' },
  session: { defaultSession: { protocol: { handle: noop, registerProtocolHandler: noop }, webRequest: {}, setPermissionRequestHandler: noop }, fromPartition: () => ({ protocol: { handle: noop }, webRequest: {} }) },
  clipboard: { writeText: noop, readText: () => '', writeHTML: noop, write: noop, readHTML: () => '', clear: noop },
  ClipboardItem: class {},
  nativeTheme: { themeSource: 'system', shouldUseDarkColors: false, on: noop, removeListener: noop },
  Menu: { buildFromTemplate: () => ({ setApplicationMenu: noop, append: noop }), setApplicationMenu: noop },
  Notification: class { show() {} },
  powerSaveBlocker: { start: () => 0, stop: noop, isStarted: () => false },
}
`)

// the bundle lives in the repo tree so any runtime require() of its dependencies resolves
const bundleDir = path.join(root, 'node_modules/.cache')
fs.mkdirSync(bundleDir, { recursive: true })
const bundle = path.join(bundleDir, 'settings-resilience.ipc.cjs')
esbuild.buildSync({
  entryPoints: [path.join(root, 'src/main/ipc.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
  alias: { electron: stubPath },
  // jsonc-parser ships a UMD build whose internal requires esbuild cannot inline
  external: ['jsonc-parser'],
  // ipc.ts imports the DSH plugin's source as text (Vite's ?raw).
  loader: { '.raw.mjs': 'text' },
  logLevel: 'error'
})

// the fields the real app process always has that a plain node process does not
process.resourcesPath = path.join(tmp, 'resources')
fs.mkdirSync(process.resourcesPath, { recursive: true })

const log = []
const realError = console.error
console.error = (...a) => { log.push(a.join(' ')) }
// a listen() collision inside the MCP layer must not kill the test process
const net = require('net')
const realListen = net.Server.prototype.listen
net.Server.prototype.listen = function (...args) {
  this.on('error', (err) => log.push(`(listen error: ${err.code || err.message})`))
  return realListen.apply(this, args)
}

const bundle_ = require(bundle)

;(async () => {
  try {
    bundle_.registerIpcHandlers()
  } catch (err) {
    realError('registerIpcHandlers threw:', err)
    process.exit(1)
  }
  const settingsPath = path.join(scratch, 'settings.json')
  const mirror = path.join(scratch, 'settings.last-good.json')
  const handlers = globalThis.__HANDLES__
  // a read handler that runs loadSettings and touches nothing else
  const read = handlers.get('list-external-model-folders')
  if (!read) { realError('no list-external-model-folders handler registered'); process.exit(1) }

  const good = JSON.stringify({
    mainModelFolder: '/keep/me/models', mainBackendFolder: '/keep/me/engines',
    externalModelFolders: ['/keep/me/ext'], externalBackendFolders: ['/keep/me/extengines'],
    trackedBackends: [{ id: 'llama-cpp', repo: 'ggml-org/llama.cpp', name: 'llama.cpp', folderName: 'llama.cpp', isDefault: true }]
  })
  fs.writeFileSync(settingsPath, good)
  await read()
  // The first load of a run mirrors the file as it finishes, and a second load that starts meanwhile does not wait for
  // it, so the check waits for the mirror to appear (as a person's next start would find it) instead of reading it at once.
  const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 25)) } return fn() }
  check('a clean load mirrors settings.json', await waitFor(() => fs.existsSync(mirror) && fs.readFileSync(mirror, 'utf8') === good), log.slice(-2).join(' | '))

  log.length = 0
  fs.writeFileSync(settingsPath, good.slice(0, Math.floor(good.length / 2)))
  await read()
  check('a corrupt settings.json is reported, not hidden', log.some(l => /could not be read \(.*JSON/.test(l)), log.join(' | '))
  check('the corrupt file is kept beside the original', fs.readdirSync(scratch).some(n => /^settings\.unreadable-\d+\.json$/.test(n)))
  check('the mirror takes the place of the corrupt file, not the defaults', log.some(l => /restored from/.test(l)) && !log.some(l => /using defaults/.test(l)), log.join(' | '))
  check('the problem gets written down where a packaged app can show it', fs.existsSync(path.join(scratch, 'settings.problem.log')) && fs.readFileSync(path.join(scratch, 'settings.problem.log'), 'utf8').includes('could not be read'))

  log.length = 0
  fs.rmSync(settingsPath)
  await read()
  check('a deleted settings.json is restored from the mirror', log.some(l => /was missing/.test(l)), log.join(' | '))

  log.length = 0
  fs.rmSync(mirror)
  await read()
  check('a missing settings.json with no mirror left is treated as a fresh install', Array.isArray(await read()))
  check('no stray temp files are left in userData', fs.readdirSync(scratch).filter(n => n.endsWith('.tmp')).length === 0)

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})().catch(err => { console.error = realError; realError('unexpected:', err); process.exit(1) })
