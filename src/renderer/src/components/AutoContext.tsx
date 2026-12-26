import { useStore } from '../store/useStore'
import HybridSlider from './HybridSlider'
import { contextState } from '../../../shared/ctxState'
import { CONTEXT_POWER_OF_TWO_STEPS, snapToNearestPowerOfTwo, ladderUpTo } from '../utils/contextFormat'
import ContextRow from './ContextRow'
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
  const pastTrained = st.effectiveYarnAutoScale && contextLength > 0 && st.current > contextLength
  const checks = [
    {
      key: '--ctx-2x', label: params.get('--ctx-2x')?.label ?? 'Use 2x increments', checked: st.use2xIncrements, disabled: rowDisabled,
      onChange: (use2x: boolean) => {
        const next: Record<string, unknown> = { ...args, '__ctxUse2xIncrements': use2x }
        if (use2x && st.current > 0) next[arg] = snapToNearestPowerOfTwo(st.current, ladderUpTo(st.sliderMax))
        commit(next)
      }
    },
    // Per-template YaRN auto-scaling; the editor's effect computes --rope-scaling/--rope-scale/--yarn-orig-ctx.
    {
      key: '--yarn-auto', label: params.get('--yarn-auto')?.label ?? 'Scale automatically with YaRN', title: params.get('--yarn-auto')?.description,
      checked: st.yarnAutoScale, disabled: rowDisabled, onChange: (on: boolean) => commit({ ...args, '__yarnAutoScale': on })
    }
  ]
  return (
    <ContextRow label={cmd.label} description={cmd.description} arg={`${cmd.short ? `${cmd.short}, ` : ''}${cmd.arg}`}
      changed={changed} onReset={changed ? () => rowReset?.(cmd) : undefined} resetDisabled={disabled} checks={checks}
      notes={pastTrained ? [{ text: `The context is past the trained ${contextLength}, so YaRN scaling is applied.${!st.yarnAutoScale && st.globalYarnUpscale ? ' (The global \"upscale to AutoFit\" setting turned it on.)' : ''}`, tone: 'info' }] : []}>
      <HybridSlider
        value={val as number | string} min={0} max={st.sliderMax} step={1}
        onChange={v => update(cmd, arg, v)}
        placeholder="32768" defaultVal={32768} disabled={rowDisabled}
        useSpacedFormat
        use2xIncrements={st.use2xIncrements}
        ladderSteps={CONTEXT_POWER_OF_TWO_STEPS}
      />
      {ctxDisabled && (
        <span style={{ fontSize: 10, color: 'var(--warning)', marginLeft: 6, whiteSpace: 'nowrap' }} title="Automatic Context Fill is on: llama-server --fit decides context">
          auto (--fit)
        </span>
      )}
    </ContextRow>
  )
}
