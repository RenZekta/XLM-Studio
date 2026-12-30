import '../preload/index'
import { ipcRenderer } from './electron'
import type { ChatTemplateContext } from '../shared/types'

// Another device cannot reach an engine on 127.0.0.1: XLM Studio puts its chat behind the same sign-in, and it opens
// in a tab of its own. The tab is opened at once, during the click, or the browser would block it.
async function openChat(port: number, name?: string, ctxSizeOrTemplate?: number | ChatTemplateContext, template?: ChatTemplateContext): Promise<void> {
  const tab = window.open('', '_blank')
  const ctxSize = typeof ctxSizeOrTemplate === 'number' ? ctxSizeOrTemplate : undefined
  const context = typeof ctxSizeOrTemplate === 'object' ? ctxSizeOrTemplate : template
  try {
    const chat = await ipcRenderer.invoke('open-chat-window', port, name, ctxSize, context)
    if (chat?.url && tab) { tab.opener = null; tab.location.replace(chat.url) }
    else tab?.close()
  } catch (e) {
    tab?.close()
    window.alert(e instanceof Error ? e.message : String(e))
  }
}
const api = (window as any).api
api.openChatWindow = openChat
api.openDetachedChatWindow = openChat

void import('../renderer/src/main')
