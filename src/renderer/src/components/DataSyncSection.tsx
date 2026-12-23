import React, { useEffect, useState } from 'react'
import { FolderSync, FolderOpen } from 'lucide-react'
import type { DataSyncStatus } from '../../../shared/dataSync'

export default function DataSyncSection() {
  const [status, setStatus] = useState<DataSyncStatus | null>(null)
  const [error, setError] = useState('')

  useEffect(() => { window.api.getDataSync().then(setStatus).catch(() => {}) }, [])
  if (!status) return null

  async function apply(enabled: boolean, folder: string | null) {
    setError('')
    const res = await window.api.setDataSync({ enabled, folder })
    if (!res.success) setError(res.error ?? 'Could not change Data Sync.')
    else setStatus(await window.api.getDataSync())
  }

  async function pick() {
    const folder = await window.api.pickFolder()
    if (folder) await apply(status!.enabled, folder)
  }

  return (
    <div className="settings-section">
      <div className="settings-section-title"><FolderSync /> Data Sync</div>
      <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
        <div className="mmproj-widget-row" style={{ width: '100%' }}>
          <span className="mmproj-widget-label">Keep data in a shared folder</span>
          <label className="toggle">
            <input type="checkbox" checked={status.enabled} disabled={!status.folder && !status.enabled} onChange={() => apply(!status.enabled, status.folder)} />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
        <div style={{ display: 'flex', gap: 8, width: '100%', alignItems: 'center' }}>
          <span className="mono" style={{ flex: 1, minWidth: 0, fontSize: 12, wordBreak: 'break-all' }}>{status.folder ?? 'No folder selected'}</span>
          <button className="btn btn-secondary btn-sm" onClick={pick}><FolderOpen size={13} /> Select folder</button>
          {status.folder && <button className="btn btn-ghost btn-sm" onClick={() => apply(false, null)}>Clear</button>}
        </div>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          Shares Templates, engine cards, monitoring and benchmark data and personal settings. An empty folder receives a copy of
          this system's data; a folder with data is used as it is. This system's own data is kept and returns when Data Sync is off.
          Changes restart XLM Studio.
        </p>
        {status.enabled && !status.active && <div className="form-hint" style={{ color: 'var(--warning)' }}>Using this system's data: {status.error ?? 'restart to use the folder.'}</div>}
        {error && <div className="form-hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      </div>
    </div>
  )
}
