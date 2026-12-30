import React, { useEffect, useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import type { ReverseProxyStatus } from '../../../shared/reverseProxy'

// Settings > the reverse proxy: models started and switched by the name a request asks for.
export default function ReverseProxySettings() {
  const [status, setStatus] = useState<ReverseProxyStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const load = () => window.api.getReverseProxy().then(setStatus).catch(() => {})
    load()
    // Ports open and close with the Templates and with what is running.
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  if (!status) return null

  async function change(run: () => Promise<ReverseProxyStatus>) {
    setBusy(true)
    try { setStatus(await run()) } catch (e) { alert(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const switchRow = (label: string, sub: string, checked: boolean, set: (on: boolean) => Promise<ReverseProxyStatus>) => (
    <div className="settings-row" style={{ borderBottom: 'none' }}>
      <div>
        <div className="settings-row-label">{label}</div>
        <div className="settings-row-sub">{sub}</div>
      </div>
      <div className="toggle-wrap">
        <label className="toggle">
          <input type="checkbox" checked={checked} disabled={busy} onChange={e => change(() => set(e.target.checked))} aria-label={label} />
          <span className="toggle-track"></span><span className="toggle-thumb"></span>
        </label>
      </div>
    </div>
  )

  return (
    <div className="settings-section">
      <div className="settings-section-title"><ArrowLeftRight /> Reverse proxy</div>
      {switchRow('Start and switch models on request',
        'A request to a Template\'s port that names the Template starts it. A name that fits one Template picks it. Any other name goes to the running model, or starts the port\'s Main Template. Requests are taken in the order received.',
        status.enabled, window.api.setReverseProxy)}
      {status.enabled && switchRow('Sole run',
        'Load one model at a time. When off, models are loaded side by side if they fit in memory, and stopped only to make room.',
        status.soleRun, window.api.setSoleRun)}
      {status.enabled && (
        <div className="settings-row" style={{ borderBottom: 'none' }}>
          <div>
            <div className="settings-row-label">Unload idle models after (minutes)</div>
            <div className="settings-row-sub">Applies to models loaded by a request, not to ones you start. 0 keeps them loaded.</div>
          </div>
          <input
            key={status.idleUnloadMinutes} className="form-input" type="number" min={0} max={1440} style={{ width: 90, flexShrink: 0 }}
            defaultValue={status.idleUnloadMinutes} disabled={busy} aria-label="Unload idle models after minutes"
            onBlur={e => { const minutes = Number(e.target.value); if (e.target.value !== '' && minutes !== status.idleUnloadMinutes) change(() => window.api.setIdleUnload(minutes)) }}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
          />
        </div>
      )}
      {status.ports.length > 0 && (
        <div className="settings-row-sub">
          Listening on {status.ports.length === 1 ? 'port' : 'ports'} {status.ports.join(', ')}.
          {!status.enabled && ' Models started with the proxy on keep it until they stop.'}
        </div>
      )}
      {status.errors.map(e => (
        <div key={e.port} className="settings-row-sub" style={{ color: 'var(--danger)' }}>Port {e.port} is {e.error}.</div>
      ))}
      <div className="settings-row-sub">A model that is already running changes over when it is restarted.</div>
    </div>
  )
}
