import { RotateCcw } from 'lucide-react'
import { useStore } from '../store/useStore'
import HybridSlider from './HybridSlider'
import { contextState } from '../../../shared/ctxState'
import { formatWithSpaces, CONTEXT_POWER_OF_TWO_STEPS, snapToNearestPowerOfTwo, ladderUpTo } from '../utils/contextFormat'
import type { BlockEnv } from './CardBlocks'

// The context size row with the app's own handling of the llama.cpp engine (`auto`): the slider can follow the 2x
// ladder, ends at the model's native context (2 097 152 while YaRN scaling is on), is switched off while Automatic
// Context Fill decides, and carries the switches for the 2x ladder and for automatic YaRN scaling.
export function AutoContext({ block: b, params, args, ctx, disabled, commit, update, rowChanged, rowReset }: BlockEnv) {
  const modelDefaults = useStore(s => s.modelDefaults)
  const arg = b.arg ?? '--ctx-size'
  const cmd = params.get(arg)
  if (!cmd) return null
  const contextLength = ctx.model?.contextLength ?? 0
  const st = contextState(args, modelDefaults, contextLength)
  const val = args[arg] ?? ''
  const ctxDisabled = st.autoFill === 'auto'
  const rowDisabled = !!disabled || ctxDisabled
  const changed = rowChanged ? rowChanged(cmd, val) : false
  const check = (off: boolean): React.CSSProperties => ({ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', cursor: off ? 'not-allowed' : 'pointer' })
  return (
    <div className={`cmd-row ${changed ? 'changed-param' : ''} cmd-row-hybrid`}>
      {changed && <div className="changed-indicator" />}
      <div className="cmd-label-group">
        <div className="cmd-label tooltip-wrap">
          {cmd.label}
          <span className="tooltip">{cmd.description}</span>
        </div>
        <div className="cmd-arg">{cmd.short ? `${cmd.short}, ` : ''}{cmd.arg}</div>
      </div>
      <div className="cmd-input-group">
        <HybridSlider
          value={val as number | string} min={0} max={st.sliderMax} step={1}
          onChange={v => update(cmd, arg, v)}
          placeholder="32768" defaultVal={32768} disabled={rowDisabled}
          useSpacedFormat
          use2xIncrements={st.use2xIncrements}
          ladderSteps={CONTEXT_POWER_OF_TWO_STEPS}
        />
        {ctxDisabled && (
          <span style={{ fontSize: 10, color: 'var(--warning)', marginLeft: 6, whiteSpace: 'nowrap' }} title="Automatic Context Fill is on — llama-server --fit decides context">
            auto (--fit)
          </span>
        )}
        {/* "Use 2x increments" locks the slider above to the 2k/4k/8k/.../2M ladder and formats the number field
            with spaces, same convention as the global AutoFit slider in Settings. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 6, flexWrap: 'wrap' }}>
          <label style={check(rowDisabled)}>
            <input type="checkbox" checked={st.use2xIncrements} disabled={rowDisabled} onChange={e => {
              const use2x = e.target.checked
              const next: Record<string, unknown> = { ...args, '__ctxUse2xIncrements': use2x }
              if (use2x && st.current > 0) next[arg] = snapToNearestPowerOfTwo(st.current, ladderUpTo(st.sliderMax))
              commit(next)
            }} />
            Use 2x increments
          </label>
          {/* Per-template YaRN auto-scaling; the editor's effect computes --rope-scaling/--rope-scale/--yarn-orig-ctx. */}
          <label style={check(rowDisabled)} title="Overrides RoPE Scaling to 'yarn', unlocks this slider to 2 097 152, and auto-computes the scale factor needed to reach whatever context you pick.">
            <input type="checkbox" checked={st.yarnAutoScale} disabled={rowDisabled} onChange={e => {
              commit({ ...args, '__yarnAutoScale': e.target.checked })
            }} />
            Automatic YaRN scaling control
          </label>
        </div>
        {st.effectiveYarnAutoScale && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            {contextLength > 0
              ? `Native context: ${formatWithSpaces(contextLength)}. RoPE Scaling, RoPE Scale and YaRN Original Context are now managed automatically for this preset${(!st.yarnAutoScale && st.globalYarnUpscale) ? ' (via the global "upscale to AutoFit" setting)' : ''}.`
              : `Waiting on model metadata to know the native context to scale from…`}
          </div>
        )}
      </div>
      {changed && <button type="button" className="cmd-reset-btn" onClick={() => rowReset?.(cmd)} disabled={disabled} title="Reset to default"><RotateCcw size={12} /></button>}
    </div>
  )
}
