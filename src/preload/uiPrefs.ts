import { ipcRenderer } from 'electron'
import { SHARED_UI_KEYS } from '../shared/dataSync'

// Carries the shared localStorage preferences to and from the data folder. It runs before the
// page's scripts, which read them as they load. This system's own values are set aside while a
// folder is in use and put back afterwards.

const own = (key: string): string => `xlm_own:${key}`

export function syncUiPrefs(storage: Storage): void {
  const shared: Record<string, string> | null = ipcRenderer.sendSync('ui-prefs-load')
  const fresh = !!shared && Object.keys(shared).length === 0
  for (const key of SHARED_UI_KEYS) {
    const kept = storage.getItem(own(key))
    if (shared) {
      if (kept === null) storage.setItem(own(key), JSON.stringify(storage.getItem(key)))
      if (fresh) continue
      if (shared[key] === undefined) storage.removeItem(key)
      else storage.setItem(key, shared[key])
    } else if (kept !== null) {
      const value: string | null = JSON.parse(kept)
      if (value === null) storage.removeItem(key)
      else storage.setItem(key, value)
      storage.removeItem(own(key))
    }
  }
  if (!shared) return
  let last = JSON.stringify(shared)
  const push = (): void => {
    const now: Record<string, string> = {}
    for (const key of SHARED_UI_KEYS) { const v = storage.getItem(key); if (v !== null) now[key] = v }
    const text = JSON.stringify(now)
    if (text !== last) { last = text; ipcRenderer.send('ui-prefs-save', now) }
  }
  setInterval(push, 2000)
  addEventListener('pagehide', push)
}
