// Puts a FILE on the clipboard, so that Ctrl+V in a file manager, a chat or a mail pastes the file
// (not its text). Electron's clipboard.write takes a text/uri-list entry for it: an RFC 2483 list of
// file:// URIs, one per line, CRLF between. That is the documented way and works on all three systems.
// GNOME's file managers read their own format (x-special/gnome-copied-files: "copy", a newline, the
// URI) and ignore the list, so on Linux it is offered with it; if the system clipboard refuses that
// raw format, the list alone is written.

import { pathToFileURL } from 'url'

type Entries = Record<string, string>

// What to write, most complete first. One entry is a ClipboardItem's map from format to payload.
export function fileClipboardAttempts(file: string, platform: string = process.platform): Entries[] {
  const uri = pathToFileURL(file).href
  const list: Entries = { 'text/uri-list': `${uri}\r\n` }
  if (platform !== 'linux') return [list]
  return [
    { ...list, 'electron application/osclipboard;format="x-special/gnome-copied-files"': `copy\n${uri}` },
    list
  ]
}

// `clipboard` is Electron's, `makeItem` builds an Electron ClipboardItem; both are handed in so that
// this file does not need Electron.
export async function copyFileToClipboard<Item>(
  file: string,
  clipboard: { write: (items: Item[]) => Promise<void> },
  makeItem: (entries: Entries) => Item,
  platform: string = process.platform
): Promise<{ ok: boolean; error?: string }> {
  let last = ''
  for (const entries of fileClipboardAttempts(file, platform)) {
    try {
      await clipboard.write([makeItem(entries)])
      return { ok: true }
    } catch (err) {
      last = (err as Error)?.message ?? String(err)
    }
  }
  return { ok: false, error: last }
}
