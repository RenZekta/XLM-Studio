import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { AsyncLocalStorage } from 'async_hooks'
import { X509Certificate } from 'crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync } from 'fs'
import { hostname, networkInterfaces, tmpdir } from 'os'
import { basename, join } from 'path'
import { generate } from 'selfsigned'
import { accountName, Sessions, verifyOsPassword } from './auth'
import { isPrivateAddress } from './network'
import { createWebServer, sessionToken } from './server'
import { openRemoteChat } from '../ipc'
import { closeGateways } from '../chatUi'
import type { ChatTemplateContext } from '../../shared/types'

// The web UI: the app's own interface for a browser on another device of the same network. The page is the built
// renderer; its calls arrive here and go to the same handlers as the window's.

type Handler = (event: any, ...args: any[]) => any
const handlers = new Map<string, Handler>()
const listeners = new Map<string, Handler>()

// Must run before the handlers are registered.
export function captureIpcHandlers(): void {
  const handle = ipcMain.handle.bind(ipcMain)
  const on = ipcMain.on.bind(ipcMain)
  const removeHandler = ipcMain.removeHandler.bind(ipcMain)
  ipcMain.handle = (channel, fn) => { handlers.set(channel, fn as Handler); handle(channel, fn) }
  ipcMain.on = (channel, fn) => { listeners.set(channel, fn as Handler); return on(channel, fn) }
  ipcMain.removeHandler = channel => { handlers.delete(channel); removeHandler(channel) }
}

// While a remote call runs, desktop dialogs take the answer the browser sent, and nothing opens on this screen.
interface RemoteCall { path?: string; saved: string[]; opened: string[]; notice?: string; dir: () => string }
const remoteCall = new AsyncLocalStorage<RemoteCall>()

function patchDesktop(): void {
  const openDialog = dialog.showOpenDialog.bind(dialog) as Handler
  const saveDialog = dialog.showSaveDialog.bind(dialog) as Handler
  const openExternal = shell.openExternal.bind(shell)
  const openPath = shell.openPath.bind(shell)
  dialog.showOpenDialog = (async (...args: any[]) => {
    const call = remoteCall.getStore()
    if (!call) return openDialog(...(args as [any]))
    return { canceled: !call.path, filePaths: call.path ? [call.path] : [] }
  }) as typeof dialog.showOpenDialog
  dialog.showSaveDialog = (async (...args: any[]) => {
    const call = remoteCall.getStore()
    if (!call) return saveDialog(...(args as [any]))
    const opts = args[args.length - 1] ?? {}
    const filePath = join(call.dir(), basename(String(opts.defaultPath || 'export.json')).replace(/[<>:"/\\|?*]/g, '_'))
    call.saved.push(filePath)
    return { canceled: false, filePath }
  }) as typeof dialog.showSaveDialog
  shell.openExternal = async (url, options) => {
    const call = remoteCall.getStore()
    if (!call) return openExternal(url, options)
    if (/^https?:/i.test(url)) call.opened.push(url)
  }
  shell.openPath = async path => {
    const call = remoteCall.getStore()
    if (!call) return openPath(path)
    call.notice = 'Folders and files open only on the computer that runs XLM Studio.'
    return call.notice
  }
}

const dir = () => join(app.getPath('userData'), 'webui')
const DEFAULT_PORT = 8480

function readConfig(): { enabled: boolean; port: number } {
  try {
    const c = JSON.parse(readFileSync(join(dir(), 'config.json'), 'utf8'))
    return { enabled: c.enabled === true, port: Number.isInteger(c.port) && c.port >= 1024 && c.port <= 65535 ? c.port : DEFAULT_PORT }
  } catch {
    return { enabled: false, port: DEFAULT_PORT }
  }
}

function lanAddresses(): Array<{ address: string; label: string }> {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? [])
    .filter(i => !i.internal && i.family === 'IPv4' && isPrivateAddress(i.address))
    .map(i => {
      const [a, b] = i.address.split('.').map(Number)
      return { address: i.address, label: a === 100 && b >= 64 && b <= 127 ? 'Tailscale' : name }
    }))
}

// Self-signed, made once and kept, so a browser's exception for it keeps working.
function certificate(): { key: string; cert: string } {
  const file = join(dir(), 'tls.json')
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    if (new Date(new X509Certificate(saved.cert).validTo).getTime() > Date.now() + 86_400_000) return saved
  } catch { /* none yet, or unreadable */ }
  const names = [{ type: 2, value: 'localhost' }, { type: 2, value: hostname() }]
  const ips = [{ type: 7, ip: '127.0.0.1' }, ...lanAddresses().map(a => ({ type: 7, ip: a.address }))]
  const made = generate([{ name: 'commonName', value: `XLM Studio on ${hostname()}`.slice(0, 64) }], {
    keySize: 2048, days: 825, algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [...names, ...ips] }
    ]
  })
  const tls = { key: made.private, cert: made.cert }
  mkdirSync(dir(), { recursive: true })
  writeFileSync(file, JSON.stringify(tls), { mode: 0o600 })
  return tls
}

let web: ReturnType<typeof createWebServer> | null = null
let sessions: Sessions | null = null
let mainWindow: BrowserWindow | null = null
let lastError: string | null = null
let tls: { key: string; cert: string } | null = null

export function attachWindow(window: BrowserWindow): void {
  mainWindow = window
  const contents = window.webContents
  const send = contents.send.bind(contents)
  // Everything the main window is told, signed-in browsers are told too.
  contents.send = (channel: string, ...args: any[]) => { web?.emit(channel, args[0]); send(channel, ...args) }
  window.on('closed', () => { if (mainWindow === window) mainWindow = null })
}

const sender = () => mainWindow && !mainWindow.isDestroyed()
  ? mainWindow.webContents
  : { send: (channel: string, payload: unknown) => web?.emit(channel, payload), isDestroyed: () => false }

// These act on this computer's windows, or decide who may sign in.
const WINDOW_ONLY = new Set(['open-detached-chat-window', 'reset-chat-origin', 'add-chat-tab', 'notify-tab-moved'])
const HOST_ONLY = new Set(['webui-set', 'webui-forget-devices'])

async function remoteRpc(request: { channel: string; args: unknown[]; answer?: any; kind?: string; host: string }) {
  const { channel, args } = request
  if (HOST_ONLY.has(channel)) throw new Error('This can only be changed on the computer that runs XLM Studio.')
  if (WINDOW_ONLY.has(channel)) return {}
  if (channel === 'webui-get') return { result: { remote: true, account: accountName() } }
  if (channel === 'open-chat-window') {
    const chat = await openRemoteChat?.(Number(args[0]), {
      tls: tls!,
      authorize: req => isPrivateAddress(req.socket.remoteAddress) && !!sessions?.valid(sessionToken(req))
    }, typeof args[1] === 'string' ? args[1] : undefined, args[3] as ChatTemplateContext | undefined)
    if (!chat) return { notice: 'The chat of this engine could not be opened. Check that it is running.' }
    return { result: { url: `https://${request.host.replace(/:\d+$/, '')}:${chat.port}${chat.path || '/'}` } }
  }
  if (request.kind === 'send') {
    listeners.get(channel)?.({ sender: sender() }, ...args)
    return {}
  }
  // The chat of a Template started from a browser does not open on this computer's screen.
  if (channel === 'run-model' && args[0] && typeof args[0] === 'object') args[0] = { ...args[0], openBrowser: false }
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`Unknown request: ${channel}`)
  let scratch: string | null = null
  const call: RemoteCall = { saved: [], opened: [], dir: () => (scratch ??= mkdtempSync(join(tmpdir(), 'xlm-web-'))) }
  try {
    const answer = request.answer
    if (typeof answer?.path === 'string') call.path = answer.path.trim()
    else if (typeof answer?.upload?.data === 'string') {
      call.path = join(call.dir(), basename(String(answer.upload.name || 'upload.json')))
      writeFileSync(call.path, Buffer.from(answer.upload.data, 'base64'))
    }
    const result = await remoteCall.run(call, async () => handler({ sender: sender() }, ...args))
    const downloads = call.saved.filter(f => existsSync(f)).map(f => ({ name: basename(f), data: readFileSync(f).toString('base64') }))
    return { result, downloads, open: call.opened, notice: call.notice }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}

function stop(): void {
  web?.close()
  web = null
  closeGateways({ scope: 'remote' })
}

async function start(): Promise<void> {
  stop()
  lastError = null
  const config = readConfig()
  if (!config.enabled) return
  try {
    tls = certificate()
    const next = createWebServer({
      tls, sessions: sessions!, staticDir: join(__dirname, '../renderer'), account: accountName(), computer: hostname(),
      verifyPassword: p => verifyOsPassword(p), rpc: remoteRpc
    })
    await next.listen(config.port)
    web = next
  } catch (e) {
    lastError = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${config.port} is in use. Choose another.` : String(e)
  }
}

function status() {
  const config = readConfig()
  return {
    remote: false, ...config, running: !!web, error: lastError, account: accountName(), devices: sessions?.count() ?? 0,
    urls: lanAddresses().map(a => ({ url: `https://${a.address}:${config.port}`, label: a.label })),
    fingerprint: web && tls ? new X509Certificate(tls.cert).fingerprint256 : null
  }
}

export function initWebUi(): void {
  sessions = new Sessions(join(dir(), 'sessions.json'))
  patchDesktop()
  ipcMain.handle('webui-get', () => status())
  ipcMain.handle('webui-set', async (_e, next: { enabled: boolean; port: number }) => {
    mkdirSync(dir(), { recursive: true })
    const port = Number.isInteger(next.port) && next.port >= 1024 && next.port <= 65535 ? next.port : DEFAULT_PORT
    writeFileSync(join(dir(), 'config.json'), JSON.stringify({ enabled: next.enabled === true, port }))
    await start()
    return status()
  })
  ipcMain.handle('webui-forget-devices', () => {
    sessions?.revokeAll()
    web?.closeStreams()
    closeGateways({ scope: 'remote' })
    return status()
  })
  void start()
}

export const shutdownWebUi = stop
