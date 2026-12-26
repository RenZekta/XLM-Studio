import { session } from 'electron'

// Basalt and Caldera only let pages of this computer frame theirs, which leaves out the chat window (a file:// page).
// For running engines the frame-ancestors rule is taken off the response.
export function allowFramedEngineUi(isEngineUrl: (url: string) => boolean): void {
  // Optional: without it the other IPC handlers must still be registered.
  session.defaultSession.webRequest?.onHeadersReceived?.({ urls: ['http://127.0.0.1/*'] }, (details, done) => {
    if (details.resourceType !== 'subFrame' || !isEngineUrl(details.url)) return done({})
    const headers = { ...details.responseHeaders }
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase()
      if (lower === 'x-frame-options') delete headers[name]
      else if (lower === 'content-security-policy') headers[name] = headers[name].map(v => v.replace(/frame-ancestors[^;]*;?/i, ''))
    }
    done({ responseHeaders: headers })
  })
}
