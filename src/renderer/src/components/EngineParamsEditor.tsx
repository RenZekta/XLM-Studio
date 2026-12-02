import { ParamControl } from './paramParts'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Box, Cpu, Database, GitBranch, Image as ImageIcon, Lock, RotateCcw, Server, Wind, Wrench, Zap } from 'lucide-react'
import { useStore } from '../store/useStore'
import SegmentedToggle from './SegmentedToggle'
import HybridSlider from './HybridSlider'
import CommandPreview, { type PreviewToken } from './CommandPreview'
import { strataInfoFor, strataVisionReader } from '../../../shared/strata'
import { estimateStrataMemoryFor } from '../../../shared/strataMemory'
import type { CommandParam, CommandsSchema, StrataSettings, Template } from '../../../shared/types'
import { ENGINES, type EngineId } from '../../../shared/engines'
import {
  buildStrataArgv, buildStrataQuickBaseline, strataDefaults, strataLaunchSource, strataLaunchWarnings,
  STRATA_NATIVE_CONTEXT, strataIsCommon
} from '../../../shared/strata'
import { resolveEngineBackend } from '../utils/engineBackends'
import { syncYarnAuto } from '../../../shared/yarnAuto'
import { formatWithSpaces, snapToNearestPowerOfTwo, ladderUpTo } from '../utils/contextFormat'
import { markTemplateSavePending, markTemplateSaveDone } from '../utils/templateSync'
import { activeServerOverrides, findPortConflict } from '../utils/templatePort'
import ServerParamsBlock from './ServerParamsBlock'
import LayoutSections, { type LayoutSection } from './LayoutSections'
import SelectMenu from './SelectMenu'

// Parameter editor for engines whose settings are a short, flat list (Strata).
// llama.cpp keeps CmdParamsEditor, which carries a lot of llama-only logic
// (GPU layers, MoE offload, speculative decoding, YaRN, mmproj). Both edit the
// same Template `args`, share the preset marker `__lastPreset`, the Common /
// Full switch and the Preview. There is no Manual preset here: with so few
// settings, all of them chosen automatically, it would add nothing.
//
// A value left out of `args` is not shown as "Default": the field shows the
// value the engine will actually use (strataDefaults). Presets work as in the
// llama.cpp editor: each has its own baseline, a field is highlighted when it
// differs from the SELECTED preset's baseline, and editing never switches the
// preset.

interface Props {
  engine: EngineId
  templateId?: string
  args: Record<string, any>
  onChange?: (args: Record<string, any>) => void
  modelPathFallback?: string
  serverPortFallback?: number
  // Receives the Server block's port edits when the Template is not saved yet.
  onServerPortChange?: (port: number) => void
  disabled?: boolean
  // Edit Layout is on: every group and parameter is listed so it can be placed, whatever the Common/Full filter says.
  layoutEditing?: boolean
  backendKey?: string | null
  headerPortalTarget?: HTMLElement | null
}

type Preset = 'fullauto' | 'quick'

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  Box: <Box size={14} />, Cpu: <Cpu size={14} />, Zap: <Zap size={14} />, Database: <Database size={14} />,
  Wind: <Wind size={14} />, Server: <Server size={14} />, GitBranch: <GitBranch size={14} />,
  Image: <ImageIcon size={14} />, Wrench: <Wrench size={14} />
}

// Server parameters kept in `args`; the port is the Template's own field.
const SERVER_ARGS = ['--host', '--api-key']

// Slider ceiling while Automatic YaRN scaling control is on, as in the llama.cpp
// editor.
const CTX_YARN_MAX = 2097152

function kLabel(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n)
}

// A comparison that treats 2048 and "2048" alike.
function same(a: unknown, b: unknown): boolean {
  return String(a ?? '') === String(b ?? '')
}

export default function EngineParamsEditor({
  engine, templateId, args, onChange, modelPathFallback, serverPortFallback, onServerPortChange,
  disabled: disabledProp, backendKey: backendKeyProp, headerPortalTarget, layoutEditing = false
}: Props) {
  const {
    updateCard, cards, ggufMetadata, backends, activeBackend, engineGlobals,
    vramInfo, systemRam, modelDefaults, baseUrlOverride, paramViewMode, setParamViewMode
  } = useStore()
  const card = templateId ? cards.find(c => c.template.id === templateId) : null
  const disabled = disabledProp || card?.status === 'running'
  const modelPath = modelPathFallback ?? card?.template.modelPath ?? ''
  const port = serverPortFallback ?? card?.template.serverPort ?? 8080
  const meta = modelPath ? ggufMetadata[modelPath] : undefined

  const build = useMemo(() => resolveEngineBackend(
    engine,
    { backendKey: backendKeyProp !== undefined ? backendKeyProp : card?.template.backendKey },
    backends, activeBackend, engineGlobals
  ), [engine, backendKeyProp, card?.template.backendKey, backends, activeBackend, engineGlobals])
  // What the engine this Template runs on says about the file.
  const verdict = strataInfoFor(meta, build?.backendKey)

  const [schema, setSchema] = useState<CommandsSchema | null>(null)
  useEffect(() => {
    let cancelled = false
    window.api.getCommands(build?.backendKey || '', engine).then(s => { if (!cancelled) setSchema(s) })
    return () => { cancelled = true }
  }, [build?.backendKey, engine])

  // What the launch will add on top of the template: the data folder and the
  // Strata-wide parallel override.
  // The families and variants of the engine this Template runs on, for the
  // Model Family and Variant dropdowns.
  const [catalog, setCatalog] = useState<Record<string, string[]>>({})
  useEffect(() => {
    let cancelled = false
    window.api.getStrataCatalog(build?.backendKey || '')
      .then(c => { if (!cancelled) setCatalog(c?.families ?? {}) })
      .catch(() => { if (!cancelled) setCatalog({}) })
    return () => { cancelled = true }
  }, [build?.backendKey])
  const [strataCfg, setStrataCfg] = useState<{ strata: StrataSettings; strataDataDir: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    window.api.getEngineSettings().then(s => { if (!cancelled) setStrataCfg({ strata: s.strata, strataDataDir: s.strataDataDir }) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  const argsRef = useRef(args)
  argsRef.current = args
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  function commit(next: Record<string, any>, patch?: Partial<Template>) {
    if (onChange) { onChange(next); return }
    if (!templateId) return
    updateCard(templateId, { args: next, ...patch })
    // Same debounced write-through as the llama.cpp editor: one disk write
    // per burst of edits, tracked so an unsaved edit is never lost on quit.
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    else markTemplateSavePending(templateId)
    const id = templateId
    saveTimeoutRef.current = setTimeout(() => {
      saveTimeoutRef.current = null
      const latest = useStore.getState().cards.find(c => c.template.id === id)
      if (!latest) { markTemplateSaveDone(id); return }
      Promise.resolve(window.api?.saveTemplate?.(latest.template)).catch(() => {}).finally(() => markTemplateSaveDone(id))
    }, 400)
  }

  // ----- Defaults -----
  const vramTotalGb = (vramInfo?.totalVRAMMB || 0) / 1024
  const ramTotalGb = (systemRam?.totalRAMMB || 0) / 1024
  const variant = String(args['--model'] || verdict?.model || '')
  const family = String(args['--family'] || verdict?.family || '')
  // Automatic (nothing set) picks the reader the way setup does.
  const vision = strataVisionReader(args['--vision'], vramTotalGb)
  const rec = strataDefaults({ variant, family, vramTotalGb, ramTotalGb, vision })
  const effectiveCtx = Number(args['--context']) || Number(rec['--context'])
  const defaults: Record<string, string | number> = { ...strataDefaults({ variant, family, vramTotalGb, ramTotalGb, vision, context: effectiveCtx }) }
  // The identity fields default to what was detected, not to a pick.
  if (verdict?.family) defaults['--family'] = verdict.family; else delete defaults['--family']
  if (verdict?.model) defaults['--model'] = verdict.model; else delete defaults['--model']

  // ----- Presets (same model as the llama.cpp editor) -----
  // A Template saved before Manual was removed (marker 'clear') is FULL AUTO.
  const preset: Preset = args.__lastPreset === 'quick' ? 'quick' : 'fullauto'
  const quickArgs = buildStrataQuickBaseline({ contextLength: meta?.contextLength, family })
  // The value a field has in the SELECTED preset: its explicit value there,
  // else the engine default.
  const baselineOf = (arg: string) => (preset === 'quick' && quickArgs[arg] !== undefined ? quickArgs[arg] : defaults[arg])
  const effective = (arg: string) => args[arg] ?? defaults[arg]
  const isChanged = (arg: string) => !same(effective(arg), baselineOf(arg))

  // FULL AUTO sends only the model's identity; everything is left to the
  // engine's own recommendation. Quick is the shared baseline.
  // Host and API key say where the server is reachable, so presets keep them.
  const serverArgs = () => {
    const kept: Record<string, any> = {}
    for (const k of SERVER_ARGS) if (args[k] !== undefined) kept[k] = args[k]
    return kept
  }
  function applyFullAuto() { commit({ ...serverArgs(), __lastPreset: 'fullauto' }) }
  function applyQuick() { commit({ ...serverArgs(), ...quickArgs, __lastPreset: 'quick' }) }

  function update(arg: string, value: any) {
    const next = { ...args }
    if (value === null || value === undefined || value === '' || value === false) delete next[arg]
    else next[arg] = value
    commit(next)
  }
  // Back to the selected preset's own value for the field.
  function reset(arg: string) {
    update(arg, preset === 'quick' && quickArgs[arg] !== undefined ? quickArgs[arg] : null)
  }

  // ----- Automatic YaRN scaling (same control as the llama.cpp editor) -----
  const ctxUse2x = args['__ctxUse2xIncrements'] === true
  const yarnAuto = args['__yarnAutoScale'] === true
  const nativeCtx = meta?.contextLength > 0 ? meta.contextLength : STRATA_NATIVE_CONTEXT
  // Like the llama.cpp slider: the model's own context from its metadata, and
  // up to 2 097 152 while YaRN scaling is managed automatically.
  const ctxSliderMax = yarnAuto ? CTX_YARN_MAX : nativeCtx
  const ctxLadder = ladderUpTo(ctxSliderMax)
  useEffect(() => {
    if (disabled) return
    const cur = argsRef.current
    const next = syncYarnAuto(cur, { active: yarnAuto, target: Number(cur['--context']) || effectiveCtx, native: nativeCtx, origCtxFlag: false })
    if (next) commit(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yarnAuto, effectiveCtx, nativeCtx, disabled])

  // ----- Memory estimate (mirrors the engine's own setup rules) -----
  const useCurrent = modelDefaults?.useCurrentMemState !== false
  const vramGb = ((useCurrent ? vramInfo?.freeVRAMMB : vramInfo?.totalVRAMMB) || 0) / 1024
  const ramGb = ((useCurrent ? systemRam?.freeRAMMB : systemRam?.totalRAMMB) || 0) / 1024
  // The memory model follows the family and the file's own weights (GGUF tensors of every
  // shard, or a pack's section table), not the variant name alone.
  const estimate = engine === 'strata'
    ? estimateStrataMemoryFor({
        family, variant, weights: meta?.strataWeights ?? null,
        context: effectiveCtx, kv: String(effective('--kv')), vision,
        kvStreaming: String(effective('--kv-streaming')), lowRam: String(effective('--low-ram')),
        reserveMib: Number(effective('--vram-reserve-mib')),
        parallel: Number(effective('--parallel')) || 1,
        drafter: String(effective('--drafter')), backend: String(effective('--backend')),
        vramGb, ramGb, ramTotalGb
      })
    : null
  const shardsMissing = !!meta?.shardsTotal && (meta.shardsPresent ?? 0) < meta.shardsTotal

  // ----- Loading guardrail -----
  // The same modes as the llama.cpp editor, judged on this engine's own RAM
  // need (Strata maps its experts from disk in low-RAM mode, so file size
  // would wrongly block a model that fits).
  const guardMode = modelDefaults?.guardrailMode || 'strict'
  const guardFraction: Record<string, number> = { relaxed: 0.95, balanced: 0.85, strict: 0.75, custom: 0.75 }
  const totalRamGuard = (systemRam?.totalRAMMB || 0) / 1024
  const customMaxGb = modelDefaults?.customMaxSizeGB || 0
  const guardWarning = (() => {
    // Hy4-Flash and Inkling plan their RAM use and read the rest from the SSD: nothing to overcommit.
    if (!estimate || estimate.kind !== 'flash-next' || guardMode === 'off' || totalRamGuard <= 0) return ''
    const limit = totalRamGuard * (guardFraction[guardMode] ?? 0.75)
    if (guardMode === 'custom' && customMaxGb > 0 && estimate.arenaGb > customMaxGb) {
      return `The model's experts (${estimate.arenaGb.toFixed(1)} GB) exceed your custom limit of ${customMaxGb} GB.`
    }
    if (estimate.ramNeedGb > limit) {
      return `Strata needs about ${estimate.ramNeedGb.toFixed(0)} GB of RAM, above the ${guardMode} guardrail of ${limit.toFixed(0)} GB (${Math.round((guardFraction[guardMode] ?? 0.75) * 100)}% of ${totalRamGuard.toFixed(0)} GB). Loading may make the PC unresponsive.`
    }
    return ''
  })()

  // ----- Preview: the command the launch really runs, overrides applied -----
  const ignoreBaseUrlOverride = args['__ignoreBaseUrlOverride'] === true
  const serverOverrides = activeServerOverrides(baseUrlOverride, ignoreBaseUrlOverride)
  const overrideOn = serverOverrides.port !== null
  const effectivePort = serverOverrides.port ?? port
  const hostOverride = serverOverrides.host
  const apiKeyOverride = serverOverrides.apiKey
  const parallelOverride = strataCfg?.strata.parallelOverride ?? null
  const launchWarnings = strataLaunchWarnings({ ...args, '--drafter': effective('--drafter'), '--mtp': effective('--mtp') }, family)

  const preview = useMemo((): { tokens: PreviewToken[]; error?: string } => {
    if (!modelPath) return { tokens: [] }
    const built = buildStrataArgv({
      ...strataLaunchSource(modelPath, verdict, args), family: verdict?.family, model: verdict?.model, port: effectivePort,
      args: parallelOverride ? { ...args, '--parallel': parallelOverride } : args,
      host: hostOverride, apiKey: apiKeyOverride, dataDir: strataCfg?.strataDataDir
    })
    if ('error' in built) return { tokens: [], error: built.error }
    const tokens: PreviewToken[] = []
    for (let i = 0; i < built.argv.length; i++) {
      const flag = built.argv[i]
      if (!flag.startsWith('--')) continue
      const next = built.argv[i + 1]
      const hasValue = next !== undefined && !next.startsWith('--')
      if (hasValue) i++
      const title = flag === '--port' && overrideOn ? `Set by the global Base URL Override (was ${port} for this Template)`
        : flag === '--host' && hostOverride ? 'Added by the global Base URL Override -> "Serve on local network"'
          : flag === '--api-key' && apiKeyOverride ? 'Added by the global Base URL Override -> API Key'
            : flag === '--parallel' && parallelOverride ? `Set by the Strata parallel override (was ${args['--parallel'] ?? 'unset'} in this Template)`
              : flag === '--data-dir' ? 'Added from Settings > Strata > Data folder'
                : undefined
      tokens.push({ flag, value: hasValue ? next : undefined, overridden: !!title, title })
    }
    return { tokens }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args, modelPath, verdict?.family, verdict?.model, effectivePort, port, overrideOn, hostOverride, apiKeyOverride, parallelOverride, strataCfg?.strataDataDir])

  // ----- Rows -----
  // Family and Variant offer what the engine lists. The variants follow the
  // family in use (picked, else detected from the file). With no catalog they
  // stay text fields.
  const familyInUse = String(args['--family'] ?? defaults['--family'] ?? '')
  const catalogOptions = (arg: string): string[] | null => {
    const families = Object.keys(catalog)
    if (families.length === 0) return null
    if (arg === '--family') return families
    if (arg === '--model') return catalog[familyInUse] ?? Array.from(new Set(Object.values(catalog).flat()))
    return null
  }
  // A new family drops a variant it does not have.
  function changeFamily(family: string) {
    const next: Record<string, any> = { ...args }
    if (family) next['--family'] = family; else delete next['--family']
    if (next['--model'] && catalog[family] && !catalog[family].includes(String(next['--model']))) delete next['--model']
    commit(next)
  }
  const renderRow = (cmdIn: CommandParam) => {
    const options = catalogOptions(cmdIn.arg)
    const cmd: CommandParam = options
      ? { ...cmdIn, type: 'select', options, requireValue: true, emptyLabel: 'Pick one (not detected from the file)' }
      : cmdIn
    const raw = args[cmd.arg]
    const val = raw ?? defaults[cmd.arg] ?? ''
    const changed = isChanged(cmd.arg)
    const isCtx = cmd.arg === '--context'
    const managedRope = yarnAuto && (cmd.arg === '--rope-scaling' || cmd.arg === '--rope-scale')
    const rowDisabled = disabled || managedRope
    const showReset = changed && !rowDisabled
    return (
      <div key={cmd.arg} className={`cmd-row ${changed ? 'changed-param' : ''} ${isCtx ? 'cmd-row-hybrid' : ''}`}>
        {changed && <div className="changed-indicator" />}
        <div className="cmd-label-group">
          <div className="cmd-label tooltip-wrap">
            {cmd.label}
            <span className="tooltip">{cmd.description}</span>
          </div>
          <div className="cmd-arg">{cmd.arg}</div>
        </div>
        <div className="cmd-input-group">
          {isCtx && (
            <>
              {/* The value is the explicit one only, so the field can be erased to
                  type a number by hand; the engine's default shows as the placeholder. */}
              <HybridSlider
                value={raw ?? ''} min={0} max={ctxSliderMax} step={1}
                onChange={v => update('--context', v === '' || v === null || Number(v) <= 0 ? null : Number(v))}
                placeholder={String(defaults['--context'])} defaultVal={defaults['--context']} disabled={rowDisabled}
                useSpacedFormat use2xIncrements={ctxUse2x} ladderSteps={ctxLadder}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 6, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', cursor: rowDisabled ? 'not-allowed' : 'pointer' }}>
                  <input type="checkbox" checked={ctxUse2x} disabled={rowDisabled} onChange={e => {
                    const next: Record<string, any> = { ...args, '__ctxUse2xIncrements': e.target.checked }
                    if (e.target.checked && effectiveCtx > 0) next['--context'] = snapToNearestPowerOfTwo(effectiveCtx, ctxLadder)
                    commit(next)
                  }} />
                  Use 2x increments
                </label>
                <label
                  style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', cursor: rowDisabled ? 'not-allowed' : 'pointer' }}
                  title="Sets RoPE scaling to yarn and the scale factor to reach the chosen context whenever it is longer than the model's native context."
                >
                  <input type="checkbox" checked={yarnAuto} disabled={rowDisabled} onChange={e => commit({ ...args, '__yarnAutoScale': e.target.checked })} />
                  Automatic YaRN scaling control
                </label>
              </div>
              {yarnAuto && (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  Native context: {formatWithSpaces(nativeCtx)}. RoPE Scaling and RoPE Scale are now managed automatically for this Template.
                </div>
              )}
            </>
          )}
          {!isCtx && cmd.widget && (
            <ParamControl cmd={cmd} view={{ label: cmd.label, description: cmd.description, min: cmd.min, max: cmd.max, default: cmd.default, options: cmd.options }} value={raw} disabled={rowDisabled} onChange={v => update(cmd.arg, v)} />
          )}
          {!isCtx && !cmd.widget && cmd.type === 'boolean' && (
            <div className="toggle-wrap">
              <label className="toggle" style={rowDisabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
                <input type="checkbox" checked={!!val} onChange={e => update(cmd.arg, e.target.checked)} disabled={rowDisabled} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          )}
          {!isCtx && !cmd.widget && cmd.type === 'number' && (
            <input
              type="number" className="cmd-input" value={val} placeholder={cmd.placeholder}
              min={cmd.min} max={cmd.max} step="any" disabled={rowDisabled}
              onChange={e => update(cmd.arg, e.target.value === '' ? null : Number(e.target.value))}
            />
          )}
          {!isCtx && !cmd.widget && cmd.type === 'string' && (
            <input
              type="text" className="cmd-input" style={{ flex: 1, minWidth: 0 }} value={val}
              placeholder={cmd.placeholder} disabled={rowDisabled}
              onChange={e => update(cmd.arg, e.target.value)}
            />
          )}
          {!isCtx && !cmd.widget && cmd.type === 'select' && (
            <SelectMenu
              variant="compact"
              style={{ width: '100%' }}
              value={String(val)}
              placeholder={cmd.emptyLabel || 'Not set'}
              disabled={rowDisabled}
              onChange={v => cmd.arg === '--family' ? changeFamily(v) : update(cmd.arg, v)}
              options={[
                // An empty choice the schema names (Automatic) stays on offer.
                ...(cmd.emptyLabel && !cmd.requireValue ? [{ value: '', label: cmd.emptyLabel }] : []),
                ...(cmd.options ?? []).map(opt => ({ value: opt, label: cmd.optionLabels?.[opt] ?? opt })),
                // A stored value outside the list still shows as itself.
                ...(val !== '' && cmd.options && !cmd.options.includes(String(val)) ? [{ value: String(val), label: String(val) }] : [])
              ]}
            />
          )}
        </div>
        {showReset && (
          <button type="button" className="cmd-reset-btn" onClick={() => reset(cmd.arg)} title="Reset to this preset's value">
            <RotateCcw size={12} />
          </button>
        )}
      </div>
    )
  }

  // Edit Layout lists every parameter so its place is kept, but only shows the ones in the current view.
  const hiddenRows = new Set<string>()
  const visibleCategories = (schema?.categories || [])
    .map(cat => ({
      ...cat,
      commands: cat.commands.filter(c => {
        if (SERVER_ARGS.includes(c.arg)) return false
        if (paramViewMode === 'full' || strataIsCommon(c.arg, cat.name)) return true
        if (!layoutEditing) return false
        hiddenRows.add(c.arg)
        return true
      })
    }))
    .filter(cat => cat.commands.length > 0)

  const serverBlock = (
    <ServerParamsBlock
      port={port}
      host={String(args['--host'] ?? '')}
      apiKey={String(args['--api-key'] ?? '')}
      overrides={serverOverrides}
      conflict={onServerPortChange ? null : findPortConflict(cards, port, templateId)}
      disabled={disabled}
      onPortChange={p => {
        if (onServerPortChange) onServerPortChange(p)
        else commit(args, { serverPort: p })
      }}
      onHostChange={v => update('--host', v)}
      onApiKeyChange={v => update('--api-key', v)}
    />
  )
  const layoutSections: LayoutSection<CommandParam>[] = [
    { key: 'strata-server', title: 'Server', rows: [], blocks: [{ id: 'server', title: 'Server', node: serverBlock }], hideTitle: true },
    ...visibleCategories.map(cat => ({
      key: cat.name,
      title: cat.name,
      icon: CATEGORY_ICONS[cat.icon],
      rows: cat.commands,
      blocks: []
    }))
  ]

  const header = (
    <>
      <SegmentedToggle
        label="Settings:"
        options={[
          { value: 'fullauto', label: 'FULL\nAUTO', icon: null as any },
          { value: 'quick', label: 'Quick' }
        ]}
        value={preset}
        onChange={v => v === 'quick' ? applyQuick() : applyFullAuto()}
        disabled={disabled}
      />
      <SegmentedToggle
        label="Parameters:"
        options={[{ value: 'common', label: 'Common' }, { value: 'full', label: 'Full' }]}
        value={paramViewMode}
        onChange={v => setParamViewMode(v as 'common' | 'full')}
        disabled={disabled}
      />
      {disabled && card?.status === 'running' && (
        <div className="cpu-info-banner">
          <Lock size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
          Parameters are locked while the model is running. Stop it first to make changes.
        </div>
      )}
      {preset === 'fullauto' && (
        <div className="cpu-info-banner">
          <span>Every value not changed here is left to {ENGINES[engine].label}'s own recommendation for this machine.</span>
        </div>
      )}
    </>
  )

  return (
    <div>
      {headerPortalTarget ? createPortal(header, headerPortalTarget) : header}
      {estimate && (
        <div className="cpu-info-banner" style={{ flexWrap: 'wrap' }}>
          <span>KV cache: <strong>{estimate.kvGb.toFixed(1)}</strong> GB at {kLabel(effectiveCtx)} ({(estimate.kvBytesPerToken / 1024).toFixed(1)} KB/token)</span>
          {vramGb > 0 && (
            <span title={estimate.source === 'file' ? 'The expert size is read from the model file.' : undefined}>
              Experts on GPU: <strong>{estimate.expertCacheGb.toFixed(1)}</strong> of {estimate.arenaGb.toFixed(1)} GB ({Math.round(estimate.gpuShare * 100)}%)
            </span>
          )}
          {estimate.kind === 'flash-next' ? (
            ramGb > 0 && (
              <span style={estimate.fitsRam ? undefined : { color: 'var(--danger)' }}>
                RAM: needs about <strong>{estimate.ramNeedGb.toFixed(0)}</strong> GB, {useCurrent ? 'free' : 'installed'} {ramGb.toFixed(0)} GB{estimate.lowRam ? ' (low-RAM mode)' : ''}{estimate.budget ? ' for every expert; Strata reads what its RAM budget cannot hold from the file' : ''}
              </span>
            )
          ) : (
            <>
              <span>Experts in RAM: <strong>{(estimate.expertRamGb ?? 0).toFixed(1)}</strong> GB{estimate.hostKvGb > 0 ? ` (+ ${estimate.hostKvGb.toFixed(1)} GB of KV)` : ''}</span>
              <span style={estimate.ssdGb > 0.05 && estimate.ssdGb > (estimate.nearResidentGb ?? 0) ? { color: 'var(--warning)' } : undefined}>
                Read from SSD: <strong>{estimate.ssdGb.toFixed(1)}</strong> GB{estimate.ssdGb <= 0.05 ? ' (all in memory)' : estimate.ssdGb <= (estimate.nearResidentGb ?? 0) ? ' (near resident)' : ''}
              </span>
              {estimate.startable === false && <span style={{ color: 'var(--danger)' }}>The KV cache of this context does not fit the card.</span>}
            </>
          )}
        </div>
      )}
      {!estimate && engine === 'strata' && shardsMissing && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>
          Only {meta?.shardsPresent} of {meta?.shardsTotal} shards of this model are next to the file, so its memory cannot be estimated yet.
        </div>
      )}
      {guardWarning && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{guardWarning}</div>
      )}
      {launchWarnings.map(w => (
        <div key={w} className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{w}</div>
      ))}
      {verdict && verdict.kind !== 'known' && verdict.kind !== 'layout' && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>
          This file is not one Strata is known to run. Launching it may be refused by Strata's setup.
        </div>
      )}
      <LayoutSections engine={engine} sections={layoutSections} editing={layoutEditing} hiddenRows={hiddenRows} renderRow={renderRow} />
      {!schema && <div className="text-muted text-sm">No commands schema loaded. Ensure an engine is installed.</div>}
      {preview.error && <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{preview.error}</div>}
      {preview.tokens.length > 0 && (
        <CommandPreview program={/win/i.test(navigator.platform) ? 'START-HERE.bat' : 'setup.sh'} tokens={preview.tokens} />
      )}
    </div>
  )
}
