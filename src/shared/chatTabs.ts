import type { ChatTemplateContext } from './types'

export interface ChatTabData {
  url: string
  name: string
  ctxSize?: number
  template?: ChatTemplateContext
}

export interface ChatTab extends ChatTabData {
  revision: number
}

export function addChatTab(tabs: ChatTab[], data: ChatTabData): { tabs: ChatTab[]; reloaded: boolean } {
  const index = tabs.findIndex(tab => tab.url === data.url)
  if (index < 0) return { tabs: [...tabs, { ...data, revision: 0 }], reloaded: false }
  return {
    tabs: tabs.map((tab, i) => i === index ? {
      ...tab,
      ...data,
      template: data.template ?? tab.template,
      revision: tab.revision + 1
    } : tab),
    reloaded: true
  }
}
