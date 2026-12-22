import React, { useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import type { AppUpdateView } from '../../../shared/types'
import { useStore } from '../store/useStore'

// XLM Studio updating itself within one version: a newer commit of its own branch is
// built from source here and installed when the user says so.
export default function AppUpdateSection() {
  const [view, setView] = useState<AppUpdateView | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const setLogsSource = useStore(s => s.setLogsSource)
  const setView_ = useStore(s => s.setView)

  useEffect(() => {
    window.api.getAppUpdate().then(setView).catch(() => {})
    return window.api.onAppUpdateChanged(setView)
  }, [])

  const short = (c: string | null) => (c ? c.slice(0, 7) : 'unknown')
  const building = view?.phase === 'building'
  const checking = view?.phase === 'checking'

  async function install() {
    setMsg(null)
    const r = await window.api.installAppUpdate()
    if (!r.success) setMsg(r.error ?? 'Could not install the update.')
  }

  return (
    <div className="settings-section">
      <div className="settings-section-title"><Download /> XLM Studio Updates</div>
      <div className="settings-row">
        <div>
          <div className="settings-row-label">Version {view?.version ?? ''} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(commit {short(view?.current ?? null)})</span></div>
          <div className="settings-row-sub">
            {!view ? '' : view.ready ? (view.auto ? `Update ${short(view.ready.commit)} is built. It is installed the next time XLM Studio starts.` : `Update ${short(view.ready.commit)} is built and ready to install.`)
              : building ? 'Building the update from source ...'
              : view.behind ? `A newer commit is available: ${short(view.latest)} on ${view.branch}.`
              : view.latest ? 'Up to date with ' + view.branch + '.'
              : 'Not checked yet.'}
            {view?.error ? ` ${view.error}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          <button className="btn btn-secondary btn-sm" disabled={building || checking} onClick={() => window.api.checkAppUpdate().then(setView)}><RefreshCw size={13} /> Check</button>
          {building
            ? <button className="btn btn-secondary btn-sm" onClick={() => window.api.cancelAppUpdate()}>Cancel</button>
            : view?.ready
              ? <button className="btn btn-primary btn-sm" disabled={!view.canInstall} title={view.canInstall ? '' : 'Only an AppImage can replace itself'} onClick={install}>{view.auto ? 'Restart and update now' : 'Install and restart'}</button>
              : <button className="btn btn-secondary btn-sm" disabled={!view?.behind} onClick={() => window.api.buildAppUpdate().then(r => { if (!r.success && r.error) setMsg(r.error) })}>Build update</button>}
        </div>
      </div>
      <div className="settings-row">
        <div>
          <div className="settings-row-label">Update automatically</div>
          <div className="settings-row-sub">
            Looks for a newer commit of {view?.repo ?? 'the repository'} at start and every 6 hours, builds it in the background (<code>npm ci</code>, <code>npm run package</code>, in a folder of this system) and installs it silently the next time XLM Studio starts, then opens the new version. git and Node.js are installed first if they are missing.
            {' '}<a href="#" onClick={e => { e.preventDefault(); setLogsSource('build:app:update'); setView_('logs') }}>Show the build log</a>
          </div>
        </div>
        <div className="toggle-wrap">
          <label className="toggle">
            <input type="checkbox" checked={!!view?.auto} onChange={async e => setView(await window.api.setAppUpdateAuto(e.target.checked))} />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
      </div>
      {msg && <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '4px 0' }}>{msg}</div>}
    </div>
  )
}
