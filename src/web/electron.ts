// Stands in for 'electron' in the web build, so the preload script runs unchanged in a browser: its calls go to the
// XLM Studio that served the page, and its events come back over one event stream.

type Listener = (event: unknown, payload: any) => void
const listeners = new Map<string, Set<Listener>>()
let stream: EventSource | null = null

function connect(): void {
  if (stream) return
  stream = new EventSource('/api/events')
  stream.onmessage = e => {
    const { channel, payload } = JSON.parse(e.data)
    listeners.get(channel)?.forEach(l => l({}, payload))
  }
  // A refused reconnect means the sign-in ended.
  stream.onerror = () => {
    if (stream?.readyState === EventSource.CLOSED) { stream = null; void post({ channel: 'webui-get', args: [] }).then(connect, () => {}) }
  }
}

// Calls that open a dialog on the desktop: a path on the computer running XLM Studio is typed, a file is uploaded.
const PATH_PROMPTS: Record<string, string> = {
  'add-external-model-folder': 'Model folder to add',
  'add-external-backend-folder': 'Engine folder to add',
  'add-external-checkpoint-folder': 'Checkpoint folder to add',
  'pick-folder': 'Folder',
  'pick-model-file': 'Model file',
  'pick-any-file': 'File',
  'pick-strata-data-folder': 'Strata data folder'
}
const UPLOADS = new Set(['import-template', 'perf-import-session'])

function chooseUpload(): Promise<{ upload: { name: string; data: string } } | undefined> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return resolve(undefined)
      const reader = new FileReader()
      reader.onload = () => resolve({ upload: { name: file.name, data: String(reader.result).split(',')[1] ?? '' } })
      reader.readAsDataURL(file)
    }
    input.oncancel = () => resolve(undefined)
    input.click()
  })
}

function download(name: string, data: string): void {
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes]))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
}

async function post(body: object): Promise<any> {
  const res = await fetch('/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (res.status === 401) { location.replace('/login'); return new Promise(() => {}) }
  const out = await res.json()
  if (!res.ok) throw new Error(out?.error ?? `Request failed (${res.status})`)
  return out
}

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  if (channel === 'open-external') {
    const url = String(args[0])
    if (/^https?:/i.test(url)) window.open(url, '_blank', 'noopener')
    return
  }
  let answer: object | undefined
  if (PATH_PROMPTS[channel]) {
    const path = window.prompt(`${PATH_PROMPTS[channel]} (full path on the computer running XLM Studio)`)
    answer = path ? { path } : undefined
  } else if (UPLOADS.has(channel)) {
    answer = await chooseUpload()
  }
  const out = await post({ channel, args, answer })
  for (const file of out.downloads ?? []) download(file.name, file.data)
  for (const url of out.open ?? []) window.open(url, '_blank', 'noopener')
  if (out.notice) window.alert(out.notice)
  return out.result
}

export const ipcRenderer = {
  invoke,
  send(channel: string, ...args: unknown[]): void { void post({ channel, args, kind: 'send' }) },
  // Only the desktop's shared UI preferences ask synchronously; a browser keeps its own.
  sendSync(): null { return null },
  on(channel: string, listener: Listener) {
    connect()
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel)!.add(listener)
    return this
  },
  removeListener(channel: string, listener: Listener) { listeners.get(channel)?.delete(listener); return this },
  off(channel: string, listener: Listener) { return this.removeListener(channel, listener) },
  removeAllListeners(channel: string) { listeners.delete(channel); return this }
}

export const contextBridge = {
  exposeInMainWorld(name: string, value: unknown): void { (window as any)[name] = value }
}
