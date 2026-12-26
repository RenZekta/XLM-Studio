import React, { useEffect, useState } from 'react'
import { Globe } from 'lucide-react'
import type { WebUiStatus } from '../../../shared/webui'

// Settings > the web UI: this interface in a browser on another device.
export default function WebUiSettings() {
  const [status, setStatus] = useState<WebUiStatus | null>(null)
  const [port, setPort] = useState('')
  const [busy, setBusy] = useState(false)

  const show = (s: WebUiStatus) => { setStatus(s); setPort(String(s.port ?? '')) }
  useEffect(() => { window.api.getWebUi().then(show).catch(() => {}) }, [])
  if (!status) return null

  async function apply(run: () => Promise<WebUiStatus>) {
    setBusy(true)
    try { show(await run()) } catch (e) { alert(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const save = (enabled: boolean) => apply(() => window.api.setWebUi({ enabled, port: Number(port) }))

  return (
    <div className="settings-section">
      <div className="settings-section-title"><Globe /> Web UI (other devices)</div>
      {status.remote ? (
        <div className="settings-row-sub">
          You are using the web UI, signed in with the password of <b>{status.account}</b>. It is set up on the computer that runs XLM Studio.
          <div style={{ marginTop: 8 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => { void fetch('/api/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(() => location.replace('/login')) }}>Sign out this device</button>
          </div>
        </div>
      ) : (
        <>
          <div className="settings-row">
            <div>
              <div className="settings-row-label">Let other devices on this network open XLM Studio</div>
              <div className="settings-row-sub">
                LAN and Tailscale only. A device signs in once with the password of the account <b>{status.account}</b>. Whoever signs in has
                the same control as you here, including running programs on this computer.
              </div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={!!status.enabled} disabled={busy} onChange={e => save(e.target.checked)} aria-label="Web UI" />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-row-label">Port</div>
            <input className="form-input" style={{ width: 100 }} inputMode="numeric" value={port} disabled={busy} aria-label="Web UI port"
              onChange={e => setPort(e.target.value.replace(/\D/g, ''))}
              onBlur={() => { if (Number(port) !== status.port) save(!!status.enabled) }} />
          </div>
          {status.error && <div className="settings-row-sub" style={{ color: 'var(--danger)', marginTop: 8 }}>{status.error}</div>}
          {status.running && (
            <div className="settings-row-sub" style={{ marginTop: 10, lineHeight: 1.7 }}>
              Open on the other device:
              {status.urls?.length ? status.urls.map(u => (
                <div key={u.url}><code style={{ userSelect: 'all' }}>{u.url}</code> ({u.label})</div>
              )) : <div>No network address was found.</div>}
              <div style={{ marginTop: 8 }}>
                The certificate is self-signed, so the browser warns the first time (and again for a chat tab). Its SHA-256 fingerprint:
                <div><code style={{ userSelect: 'all', wordBreak: 'break-all' }}>{status.fingerprint}</code></div>
              </div>
              <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
                Signed-in devices: {status.devices}
                <button className="btn btn-secondary btn-sm" disabled={busy || !status.devices} onClick={() => apply(() => window.api.forgetWebUiDevices())}>Sign out all</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
