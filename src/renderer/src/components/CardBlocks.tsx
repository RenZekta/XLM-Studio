import React from 'react'
import { Sparkles } from 'lucide-react'
import SamplingPresets from './SamplingPresets'
import SelectMenu from './SelectMenu'
import { Banner, ParamControl, ParamRow } from './paramParts'
import type { CardBlock } from '../../../shared/cardLogic'
import { SAMPLING_PRESET_MARKER } from '../../../shared/presetBaselines'
import type { CardContext } from '../../../shared/cardContext'
import type { CommandParam } from '../../../shared/types'
import {
  applySamplingValues, applySpeculationMethod, paramView, speculationActive, speculationMethods
} from '../../../shared/cardRules'
import type { EngineCard } from '../../../shared/engineCard'
import { ChatTemplateBlock, ReasoningBlock } from './ChatBlocks'
import { MmprojBlock } from './MmprojBlock'
import { AutoSpec } from './AutoSpec'
import { DrafterSpeculation } from './DrafterSpeculation'
import { OverrideBlock } from './OverrideBlock'
import { MoeBlock } from './MoeBlock'
import { AutoContext } from './AutoContext'
import ServerParamsBlock from './ServerParamsBlock'
import type { ServerOverrides } from '../utils/templatePort'

// The composite pieces of interface a card can ask for (blocks of kind `context`, `mmproj`,
// `speculation` and `sampling`). They edit the parameters the block names and nothing else;
// the card's rules decide what the switches mean for the engine.

export interface BlockEnv {
  block: CardBlock
  card: EngineCard
  params: Map<string, CommandParam>
  // Values as the editor shows them (forced ones included) and as the user has set them.
  shown: Record<string, unknown>
  args: Record<string, unknown>
  ctx: CardContext
  disabled?: boolean
  // Parameters that rules have disabled or locked.
  isDisabled: (arg: string) => boolean
  update: (cmd: CommandParam | null, arg: string, value: unknown) => void
  // `silent` is a change the app makes on its own (a backfill): it is saved without a sync notice.
  commit: (next: Record<string, unknown>, opts?: { silent?: boolean }) => void
  // The build that runs the engine, where the app knows one that can list its devices.
  backend?: { path: string; exe: string } | null
  // The Template being edited and the build's backend key, where the app's own handling needs them.
  templateId?: string | null
  backendKey?: string | null
  // The Template's server settings, where the app's Template editor has them (the `server` block).
  server?: { port: number; overrides: ServerOverrides; conflict: string | null; onPortChange: (port: number) => void }
  // The editor's own marks on a row: whether it differs from the preset in use, and putting it back.
  rowChanged?: (cmd: CommandParam, value: unknown) => boolean
  rowReset?: (cmd: CommandParam) => void
  // The latest arguments, kept eagerly so that blocks that fix things on mount do not undo each other.
  argsRef?: React.MutableRefObject<Record<string, unknown>>
  // The usual row of a parameter, for the block's `fields`.
  renderField: (cmd: CommandParam) => React.ReactNode
  text: string
}

const checkStyle = (off: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', cursor: off ? 'not-allowed' : 'pointer'
})

// The context size: a slider that can be switched to the 2x ladder, with checkboxes for what
// the card does with the size (fill free memory, scale automatically, ...).
export function ContextBlock(env: BlockEnv) {
  return env.block.auto ? <AutoContext {...env} /> : <PlainContext {...env} />
}

function PlainContext({ block: b, params, shown, ctx, disabled, isDisabled, update, text, rowChanged, rowReset }: BlockEnv) {
  const cmd = b.arg ? params.get(b.arg) : undefined
  if (!cmd || !b.arg) return null
  const ladderOn = !!(b.ladder && shown[b.ladder] === true)
  const slider = {
    ...(cmd.slider ?? {}),
    scale: ladderOn ? 'ladder' as const : (cmd.slider?.scale ?? 'linear' as const),
    allowAuto: cmd.slider?.allowAuto ?? true
  }
  const asSlider: CommandParam = { ...cmd, widget: 'slider', slider }
  const base = paramView(cmd, ctx)
  const view = { ...base, min: base.min ?? 0, max: base.max ?? ctx.model?.contextLength ?? 131072 }
  const off = !!disabled || isDisabled(b.arg)
  const set = (arg: string, v: unknown) => update(params.get(arg) ?? null, arg, v)
  const check = (a: string) => ({ ...checkStyle(!!disabled || isDisabled(a)), fontSize: 11 })
  return (
    <ParamRow label={base.label ?? b.label ?? 'Context'} description={base.description} arg={`${cmd.short ? `${cmd.short}, ` : ''}${b.arg}`} hybrid
      changed={rowChanged ? rowChanged(cmd, shown[b.arg]) : false} onReset={rowChanged?.(cmd, shown[b.arg]) ? () => rowReset?.(cmd) : undefined} resetDisabled={disabled} resetTitle="Reset to this preset's value">
      <ParamControl cmd={asSlider} view={view} value={shown[b.arg]} disabled={off} onChange={v => update(cmd, b.arg!, v)} />
      {(b.ladder || (b.checks?.length ?? 0) > 0) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginTop: 6 }}>
          {b.ladder && (
            <label style={check(b.ladder)}>
              <input type="checkbox" checked={ladderOn} disabled={off} onChange={e => set(b.ladder!, e.target.checked)} />
              {params.get(b.ladder)?.label ?? 'Use 2x increments'}
            </label>
          )}
          {(b.checks ?? []).map(c => {
            const p = params.get(c.arg)
            return (
              <label key={c.arg} style={check(c.arg)} title={p?.description}>
                <input type="checkbox" checked={shown[c.arg] === true} disabled={!!disabled || isDisabled(c.arg)} onChange={e => set(c.arg, e.target.checked)} />
                {c.label ?? p?.label ?? c.arg}
              </label>
            )
          })}
        </div>
      )}
      {text && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{text}</div>}
    </ParamRow>
  )
}

// Speculative decoding: one way of speculating at a time (or none). Choosing sets what the
// method says and clears what the others set; the method's own parameters show below it.
export function SpeculationBlock(env: BlockEnv) {
  if (env.block.auto) return <AutoSpec {...env} />
  return env.block.files ? <DrafterSpeculation {...env} /> : <PlainSpeculation {...env} />
}

function PlainSpeculation({ block: b, card, params, shown, args, ctx, disabled, commit, renderField }: BlockEnv) {
  const methods = speculationMethods(b, ctx)
  const active = speculationActive(b, params, args, ctx)
  const chosen = methods.find(m => m.id === active)
  const off = !!disabled
  const flags = [...new Set(methods.flatMap(m => Object.keys(m.args ?? {})))].join(', ')
  return (
    <div className="spec-widget">
      <div className="mmproj-widget-title"><Sparkles size={15} /> {b.label ?? 'Speculative Decoding'}</div>
      {flags && <div className="mmproj-widget-arg">{flags}</div>}
      <div className="spec-widget-row">
        <span className="mmproj-widget-label">Method</span>
        <SelectMenu
          variant="compact" style={{ width: 240, maxWidth: '100%' }} value={active ?? ''} disabled={off}
          options={[{ value: '', label: b.offLabel || 'Off' }, ...methods.map(m => ({ value: m.id, label: m.label }))]}
          onChange={v => commit(applySpeculationMethod(card, b, v || null, args, ctx))}
        />
      </div>
      {(chosen?.description ?? (!active ? b.offDescription : undefined)) && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>{chosen?.description ?? b.offDescription}</div>}
      {!active && Object.keys(shown).some(k => (b.methods ?? []).some(m => k in m.args) && shown[k] !== undefined && shown[k] !== null && shown[k] !== '') && (
        <Banner tone="muted">The speculation parameters are set by hand and match none of the methods above.</Banner>
      )}
      {(chosen?.fields ?? []).map(a => { const p = params.get(a); return p ? <React.Fragment key={a}>{renderField(p)}</React.Fragment> : null })}
    </div>
  )
}

// The sampling presets of the app (temperature and friends), applied to the parameters the
// block maps them to. The choice is remembered in the Template like a card preset is.
export function SamplingBlock({ block: b, params, args, commit, disabled }: BlockEnv) {
  const selected = typeof args[SAMPLING_PRESET_MARKER] === 'string' ? (args[SAMPLING_PRESET_MARKER] as string) : undefined
  return (
    <SamplingPresets
      selectedId={selected} disabled={disabled}
      onApply={(values, id) => {
        const next = applySamplingValues(params, b, values as Record<string, unknown>, args)
        next[SAMPLING_PRESET_MARKER] = id
        commit(next)
      }}
    />
  )
}

// The port, host and API key of the Template's server.
export function ServerBlock({ block: b, params, args, disabled, update, server }: BlockEnv) {
  if (!server || !b.host || !b.apiKey) return null
  const host = b.host
  const apiKey = b.apiKey
  return (
    <ServerParamsBlock
      port={server.port}
      host={String(args[host] ?? '')}
      apiKey={String(args[apiKey] ?? '')}
      overrides={server.overrides}
      conflict={server.conflict}
      disabled={disabled}
      onPortChange={server.onPortChange}
      onHostChange={v => update(params.get(host) as never, host, v)}
      onApiKeyChange={v => update(params.get(apiKey) as never, apiKey, v)}
    />
  )
}

export const BLOCK_COMPONENTS: Partial<Record<CardBlock['kind'], React.ComponentType<BlockEnv>>> = {
  context: ContextBlock,
  mmproj: MmprojBlock,
  speculation: SpeculationBlock,
  sampling: SamplingBlock,
  chatTemplate: ChatTemplateBlock,
  reasoning: ReasoningBlock,
  override: OverrideBlock,
  moe: MoeBlock,
  server: ServerBlock
}
