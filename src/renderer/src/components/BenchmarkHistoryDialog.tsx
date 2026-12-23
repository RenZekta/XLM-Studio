import React from 'react'
import type { Template } from '../../../shared/types'
import { useOverlayClose } from '../hooks/useOverlayClose'
import { runOnLabel } from '../../../shared/runOn'
import BenchmarkTable from './BenchmarkTable'
import BenchmarkExport from './BenchmarkExport'

// The Template's saved benchmark runs, newest first (how many are kept is set in Settings > MCP).
export default function BenchmarkHistoryDialog({ template, onClose }: { template: Template; onClose: () => void }) {
  const overlayClose = useOverlayClose(onClose)
  const history = template.benchmarkHistory ?? []
  return (
    <div className="modal-overlay" {...overlayClose}>
      <div className="modal modal-wide" style={{ width: 'min(780px, 94vw)', maxWidth: '94vw' }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">Benchmark history: {template.name}</h2>
        </div>
        <div className="modal-body" style={{ maxHeight: '68vh', overflowY: 'auto' }}>
          {history.length === 0 && <p className="form-hint">No benchmark has been run for this Template yet.</p>}
          {history.map((r, i) => (
            <div key={r.tag} style={{ marginBottom: i === history.length - 1 ? 0 : 22 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 6 }}>
                <span style={{ fontWeight: 600 }}>{new Date(r.ranAt).toLocaleString()}</span>
                <span className="form-hint">{r.results.length} prompt{r.results.length !== 1 ? 's' : ''}</span>
              </div>
              {r.runOn && <div className="form-hint" style={{ marginBottom: 6 }}>{runOnLabel(r.runOn)}</div>}
              {r.error && <div className="form-hint" style={{ color: 'var(--danger, #d9534f)', marginBottom: 6 }}>Stopped early: {r.error}</div>}
              {r.results.length > 0 && <BenchmarkTable results={r.results} />}
              <BenchmarkExport results={r.results} template={template.name} ranAt={r.ranAt} conditions={[r.measurementConditions, runOnLabel(r.runOn)].filter(Boolean).join(' ')} error={r.error} />
            </div>
          ))}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
