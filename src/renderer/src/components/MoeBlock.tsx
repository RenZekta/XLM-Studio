import { Layers, RotateCcw } from 'lucide-react'
import HybridSlider from './HybridSlider'
import type { BlockEnv } from './CardBlocks'

// The number of active experts and the experts' weights kept on the CPU, for a mixture-of-experts model (the block
// is empty for any other). The second needs the GPU layers set by hand first.
export function MoeBlock({ block: b, params, args, ctx, disabled, commit }: BlockEnv) {
  const m = ctx.model
  const expertCount = m?.expertCount ?? 0
  if (!m || !(m.isMoe || expertCount > 0) || !b.active || !b.cpu) return null
  const put = (arg: string, value: unknown): void => {
    const next = { ...args }
    if (value === null || value === false || value === '') delete next[arg]
    else next[arg] = value
    commit(next)
  }
  const blockCount = m.layers ?? 0
  const moeMax = expertCount > 0 ? expertCount : 256
  // The active experts per token. The slider starts at the model's own value.
  const used = m.expertUsedCount || expertCount || 0
  const usedVal = args[b.active]
  const usedChanged = usedVal !== undefined && usedVal !== '' && usedVal !== used
  const cpuVal = args[b.cpu]
  const cpuSet = cpuVal !== undefined && cpuVal !== '' && cpuVal !== false
  const gl = b.gpuLayers ? args[b.gpuLayers] : undefined
  const gpuByHand = gl !== undefined && gl !== '' && gl !== false && gl !== 'auto'
  const cpuLabel = params.get(b.cpu)?.label ?? b.cpu
  return (
    <div className="spec-widget">
      <div className="mmproj-widget-title"><Layers size={15} /> {b.label}</div>
      <div className="mmproj-widget-arg">Total experts: {expertCount > 0 ? expertCount : 'unknown'} · Active experts: {used > 0 ? used : 'unknown'}</div>
      <div className={`cmd-row cmd-row-hybrid cmd-row-card ${usedChanged ? 'changed-param' : ''}`}>
        {usedChanged && <div className="changed-indicator" />}
        <div className="cmd-label-group" style={{ paddingLeft: 4 }}>
          <div className="cmd-label">{params.get(b.active)?.label ?? 'Number of Active Experts'}</div>
          <div className="cmd-arg">{b.active}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <HybridSlider
            value={usedVal ?? used}
            min={1} max={moeMax} step={1}
            onChange={v => put(b.active!, v)}
            defaultVal={used}
            disabled={disabled}
          />
          {usedChanged && (
            <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }}
              onClick={() => put(b.active!, used)}
              disabled={disabled}
              title="Reset to model default">
              <RotateCcw size={12} />
            </button>
          )}
        </div>
      </div>
      {/* Force MoE weights onto CPU layers (inverse locking) */}
      <div className={`cmd-row cmd-row-hybrid cmd-row-card ${cpuSet ? 'changed-param' : ''}`}
        title={!gpuByHand ? 'Accessible only when GPU Offload is configured manually' : ''}>
        {cpuSet && <div className="changed-indicator" />}
        <div className="cmd-label-group" style={{ paddingLeft: 4 }}>
          <div className="cmd-label">{cpuLabel}</div>
          <div className="cmd-arg">{b.cpu}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <HybridSlider
            value={cpuVal as number}
            min={0} max={blockCount > 0 ? blockCount : 120} step={1}
            onChange={v => put(b.cpu!, v)}
            placeholder={gpuByHand ? '0' : 'auto'}
            allowAuto
            disabled={disabled || !gpuByHand}
          />
          {cpuSet && (
            <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }}
              onClick={() => put(b.cpu!, '')}
              disabled={disabled}
              title="Reset to default">
              <RotateCcw size={12} />
            </button>
          )}
        </div>
        {!gpuByHand && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', fontStyle: 'italic', marginTop: 4, width: '100%', paddingLeft: 4 }}>
            Accessible only when GPU Offload is configured manually
          </div>
        )}
      </div>
    </div>
  )
}
