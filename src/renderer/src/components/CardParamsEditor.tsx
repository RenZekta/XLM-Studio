import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Box, Cpu, Database, GitBranch, Image as ImageIcon, Lock, Server, SlidersHorizontal, Wind, Wrench, Zap } from 'lucide-react'
import { useStore } from '../store/useStore'
import CommandPreview, { type PreviewToken } from './CommandPreview'
import type { CommandParam, Template } from '../../../shared/types'
import { engineDef, ENGINE_CHAT_UI_KEY, type EngineId } from '../../../shared/engines'
import { buildCardArgv, cardLauncherFile, cardReservedFlags, commonArgsOf } from '../../../shared/engineCard'
import { blockBoundArgs, blockInCommon, type CardBlock } from '../../../shared/cardLogic'
import { SAMPLING_PRESET_MARKER } from '../../../shared/presetBaselines'
import { applyPreset, cardParamMap, differsFromPreset, presetValue, overrideArgsFor, paramView, renderBlock, resolveCard, setArgValue } from '../../../shared/cardRules'
import { globalOverrideValues } from '../../../shared/cardGlobals'
import { CUSTOM_ARGS_KEY, importSupportedArgs } from '../../../shared/customArgs'
import { buildParamSections } from '../../../shared/paramSections'
import { resolveEngineBackend } from '../utils/engineBackends'
import { markTemplateSavePending, markTemplateSaveDone } from '../utils/templateSync'
import { activeServerOverrides, findPortConflict } from '../utils/templatePort'
import { useCardContext } from '../hooks/useCardContext'
import { useEngineFacts } from '../hooks/useEngineFacts'
import { useVramBudget } from '../hooks/useVramBudget'
import ServerParamsBlock from './ServerParamsBlock'
import ChatUiRow from './ChatUiRow'
import SegmentedToggle from './SegmentedToggle'
import LayoutSections, { type LayoutSection } from './LayoutSections'
import CardPresetBar, { PresetRoleToggle } from './CardPresetBar'
import { Banner, ParamControl, ParamRow, ParamSearchBox } from './paramParts'
import CustomArgsEditor from './CustomArgsEditor'
import { BLOCK_COMPONENTS } from './CardBlocks'

// Parameter editor for engines defined by a card. Rows, rules, blocks and
// presets all come from the card; the editor knows nothing else about the
// engine. It edits the same Template `args` as the other editors, with the
// same debounced save, Server block, layout editing and Preview.

interface Props {
  engine: EngineId
  templateId?: string
  args: Record<string, any>
  onChange?: (args: Record<string, any>) => void
  modelPathFallback?: string
  serverPortFallback?: number
  onServerPortChange?: (port: number) => void
  disabled?: boolean
  layoutEditing?: boolean
  backendKey?: string | null
  headerPortalTarget?: HTMLElement | null
}

// Server parameters kept in `args`; the port is the Template's own field.
const SERVER_ARGS = ['--host', '--api-key']

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  Box: <Box size={14} />, Cpu: <Cpu size={14} />, Zap: <Zap size={14} />, Database: <Database size={14} />,
  Wind: <Wind size={14} />, Server: <Server size={14} />, GitBranch: <GitBranch size={14} />,
  Image: <ImageIcon size={14} />, Wrench: <Wrench size={14} />, Sliders: <SlidersHorizontal size={14} />
}

const gb = (mb: number) => (mb / 1024).toFixed(1)

export default function CardParamsEditor({
  engine, templateId, args, onChange, modelPathFallback, serverPortFallback, onServerPortChange,
  disabled: disabledProp, backendKey: backendKeyProp, headerPortalTarget, layoutEditing = false
}: Props) {
  const { paramViewMode, setParamViewMode } = useStore()
  const { updateCard, cards, backends, activeBackend, engineGlobals, baseUrlOverride, engineOverrides, modelDefaults, cpuInfo, ggufMetadata, samplingPresets } = useStore()
  const card = templateId ? cards.find(c => c.template.id === templateId) : null
  const disabled = disabledProp || card?.status === 'running'
  const modelPath = modelPathFallback ?? card?.template.modelPath ?? ''
  const port = serverPortFallback ?? card?.template.serverPort ?? 8080
  const def = engineDef(engine)
  const engineCard = def.card ?? null
  const templateName = card?.template.name ?? ''

  const build = useMemo(() => resolveEngineBackend(
    engine,
    { backendKey: backendKeyProp !== undefined ? backendKeyProp : card?.template.backendKey },
    backends, activeBackend, engineGlobals
  ), [engine, backendKeyProp, card?.template.backendKey, backends, activeBackend, engineGlobals])

  const argsRef = useRef(args)
  argsRef.current = args
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  function commit(next: Record<string, any>, patch?: Partial<Template>) {
    if (onChange) { onChange(next); return }
    if (!templateId) return
    updateCard(templateId, { args: next, ...patch })
    // One disk write per burst of edits, tracked so an unsaved edit is never
    // lost on quit.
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


  function update(cmd: CommandParam | null, arg: string, value: any) {
    commit(setArgValue(cmd, args, arg, value))
  }

  const ignoreBaseUrlOverride = args['__ignoreBaseUrlOverride'] === true
  const serverOverrides = activeServerOverrides(baseUrlOverride, ignoreBaseUrlOverride)
  const overrideOn = serverOverrides.port !== null
  const effectivePort = serverOverrides.port ?? port

  const engineFacts = useEngineFacts(engine, build)
  const ctx = useCardContext({
    engine, args, modelPath, templateName, port: effectivePort,
    host: serverOverrides.host, apiKeySet: !!serverOverrides.apiKey, engineFacts
  })
  const meta = modelPath ? ggufMetadata[modelPath] : null
  const isMoe = !!meta?.isMoe || (meta?.expertCount || 0) > 0

  // The same resolution a launch makes, so what is shown is what is sent.
  const overrideArgs = useMemo(() => (engineCard
    ? overrideArgsFor(engineCard, engineOverrides[engine], globalOverrideValues(modelDefaults, isMoe, cpuInfo), ctx)
    : {}), [engineCard, engineOverrides, engine, modelDefaults, isMoe, cpuInfo, ctx])
  const resolved = useMemo(() => (engineCard ? resolveCard(engineCard, args, ctx, overrideArgs) : null), [engineCard, args, ctx, overrideArgs])
  const viewCtx = useMemo(() => ({ ...ctx, args: resolved?.args ?? args }), [ctx, resolved, args])

  // A new Template starts on the card's Quick preset, as a new llama.cpp Template does, once the model is read (its kind
  // and context set what Quick asks for). The sampling values the Template was seeded with do not count as values.
  const quickPreset = engineCard?.params?.presets?.find(p => p.role === 'quick')
  const samplingBlock = engineCard?.params?.blocks?.find(b => b.kind === 'sampling')
  const samplingField = useMemo(() => new Map(Object.entries(samplingBlock?.map ?? {}).map(([field, arg]) => [arg as string, field])), [samplingBlock])
  // What the projector block writes by itself is not the person's choice either.
  const selfFilled = useMemo(() => new Set(engineCard?.params?.blocks?.filter(b => b.kind === 'mmproj').map(b => b.arg ?? '--mmproj')), [engineCard])
  const hasValues = Object.keys(args).some(k => !k.startsWith('__') && !samplingField.has(k) && !selfFilled.has(k))
  const seeded = useRef<{ model: string; after: string } | null>(null)
  const settled = useRef(false)
  const ownValues = (a: Record<string, any>) => JSON.stringify(Object.entries(a).filter(([k]) => !k.startsWith('__') && !samplingField.has(k) && !selfFilled.has(k)).sort())
  useEffect(() => {
    if (disabled || templateId || !engineCard || !quickPreset || !modelPath || !meta) return
    const last = seeded.current
    let from = args
    if (last) {
      if (last.model === modelPath || args.__lastPreset !== quickPreset.id || ownValues(args) !== last.after) return
      // Every other value is one the preset gave, so it is read again for the new model.
      from = Object.fromEntries(Object.entries(args).filter(([k]) => k.startsWith('__') || samplingField.has(k) || selfFilled.has(k)))
    } else if (settled.current || args.__lastPreset !== undefined || hasValues) {
      settled.current = true
      return
    }
    const next = applyPreset(engineCard, quickPreset, from, ctx)
    seeded.current = { model: modelPath, after: ownValues(next) }
    commit(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, engineCard, quickPreset, templateId, args.__lastPreset, hasValues, modelPath, meta, ctx])

  // The preset in use: the one the Template remembers, Quick for a new Template that has none yet.
  const activePresetId: string | undefined = args.__lastPreset ?? (!templateId && !hasValues ? quickPreset?.id : undefined)
  const activePreset = (engineCard?.params?.presets ?? []).find(p => p.id === activePresetId)
  // What the preset in use gives an empty Template: a row that differs from it is marked, and can be put back.
  let presetBaseline: Record<string, unknown> | null = null
  if (activePreset && engineCard) { try { presetBaseline = applyPreset(engineCard, activePreset, {}, ctx) } catch { presetBaseline = null } }
  const unsetV = (v: unknown) => v === undefined || v === null || v === '' || v === false
  const samplingTarget = (field: string): unknown => {
    const sel = (samplingPresets ?? []).find((p: any) => p.id === args[SAMPLING_PRESET_MARKER]) ?? (samplingPresets ?? []).find((p: any) => p.isStarred) ?? samplingPresets?.[0]
    return sel?.values?.[field]
  }
  function isChanged(cmd: CommandParam, val: unknown): boolean {
    if (cmd.internal) return false
    const field = samplingField.get(cmd.arg)
    if (field) {
      // A sampling value is compared with the sampling preset only where there is one and the value is set.
      const base = samplingTarget(field)
      return base !== undefined && !unsetV(val) && String(val) !== String(base)
    }
    return !!presetBaseline && differsFromPreset(cmd, val, presetBaseline)
  }
  function resetRow(cmd: CommandParam) {
    const field = samplingField.get(cmd.arg)
    commit(setArgValue(cmd, args, cmd.arg, field ? samplingTarget(field) : presetBaseline ? presetValue(cmd, presetBaseline) : undefined))
  }

  const preview = useMemo((): { tokens: PreviewToken[]; error?: string } => {
    if (!engineCard || !modelPath) return { tokens: [] }
    const built = buildCardArgv(engineCard, {
      modelPath, port: effectivePort, host: serverOverrides.host ? '0.0.0.0' : undefined,
      apiKey: serverOverrides.apiKey || undefined, engineDir: build?.path ?? '', args, context: ctx, overrideArgs
    })
    if ('error' in built) return { tokens: [], error: built.error }
    const tokens: PreviewToken[] = []
    for (let i = 0; i < built.argv.length; i++) {
      const flag = built.argv[i]
      const isFlag = flag.startsWith('-')
      const next = built.argv[i + 1]
      const hasValue = isFlag && next !== undefined && !next.startsWith('-')
      if (hasValue) i++
      const title = flag === '--port' && overrideOn ? `Set by the global Base URL Override (was ${port} for this Template)` : undefined
      tokens.push({ flag, value: hasValue ? next : undefined, overridden: !!title, title })
    }
    return { tokens }
  }, [engineCard, args, modelPath, effectivePort, port, overrideOn, serverOverrides.host, serverOverrides.apiKey, build?.path, ctx, overrideArgs])

  // Memory estimate: the llama estimator fed with the card's own parameters.
  const mem = engineCard?.memory
  const mapped = (field: keyof NonNullable<typeof mem>['map']) => (mem?.map[field] && resolved ? resolved.args[mem.map[field] as string] : undefined)
  const isGguf = /\.gguf$/i.test(modelPath)
  // The per-layer embedding table (the n-gram table) is read from the file, not held with the weights.
  const perLayerEmbdMB = Math.min(meta?.perLayerEmbdMB ?? 0, meta?.fileSizeMB ?? 0)
  const budget = useVramBudget({
    modelPath, modelSizeMB: (meta?.fileSizeMB ?? 0) - perLayerEmbdMB, maxLayers: meta?.blockCount ?? 0,
    contextSize: Number(mapped('contextLength')) || 0, mmprojEnabled: false, mmprojSizeMB: 0,
    kvQuantType: String(mapped('cacheTypeK') || 'f16'), kvQuantTypeV: mapped('cacheTypeV') ? String(mapped('cacheTypeV')) : undefined,
    ignoreCtxOverride: true
  })

  const paramMap = useMemo(() => (engineCard ? cardParamMap(engineCard) : new Map<string, CommandParam>()), [engineCard])
  // What the blocks show themselves is not listed a second time.
  const blockArgs = useMemo(() => blockBoundArgs(engineCard?.params?.blocks), [engineCard])

  const renderRow = (cmd: CommandParam) => {
    if (!resolved) return null
    const view = paramView(cmd, viewCtx)
    const lock = resolved.locked.get(cmd.arg)
    const value = lock ? resolved.args[cmd.arg] : args[cmd.arg]
    const inRowBlocks = (engineCard?.params?.blocks ?? []).filter(b => !BLOCK_COMPONENTS[b.kind] && (b.at && typeof b.at === 'object' && b.at.after === cmd.arg) || (b.at === 'end' && lastArgOf(b.section) === cmd.arg))
    const warns = resolved.warnings.filter(w => w.at === cmd.arg)
    return (
      <React.Fragment key={cmd.arg}>
        <ParamRow label={view.label} description={view.description} arg={`${cmd.short ? `${cmd.short}, ` : ''}${cmd.arg}`} note={lock ? lock.reason : undefined} hybrid={cmd.widget === 'slider'}
          changed={!lock && isChanged(cmd, value)} onReset={!lock && isChanged(cmd, value) ? () => resetRow(cmd) : undefined} resetDisabled={disabled} resetTitle="Reset to this preset's value">
          <ParamControl cmd={cmd} view={view} value={value} disabled={disabled || !!lock || resolved.disabled.has(cmd.arg)} onChange={v => update(cmd, cmd.arg, v)} />
        </ParamRow>
        {warns.map((w, i) => <Banner key={i} tone={w.tone}>{w.text}</Banner>)}
        {inRowBlocks.map(b => <React.Fragment key={b.id}>{blockNode(b)}</React.Fragment>)}
      </React.Fragment>
    )
  }

  const firstCategory = engineCard?.params?.categories[0]?.name
  function lastArgOf(section: string | undefined): string | undefined {
    const cat = engineCard?.params?.categories.find(c => c.name === (section ?? firstCategory))
    return cat?.commands.filter(c => !SERVER_ARGS.includes(c.arg)).slice(-1)[0]?.arg
  }

  function blockNode(b: CardBlock): React.ReactNode {
    const r = renderBlock(b, viewCtx)
    if (!r) return null
    const Composite = BLOCK_COMPONENTS[b.kind]
    if (Composite && engineCard && resolved) {
      return (
        <Composite
          block={b} card={engineCard} params={paramMap} shown={resolved.args} args={args} ctx={viewCtx} disabled={disabled}
          isDisabled={arg => !!resolved.locked.get(arg) || resolved.disabled.has(arg)}
          update={update} commit={next => commit(next)} argsRef={argsRef} rowChanged={isChanged} rowReset={resetRow} renderField={renderRow} text={r.text}
        />
      )
    }
    if (b.kind === 'banner') return <Banner tone={r.tone}>{r.text}</Banner>
    if (b.kind === 'stat') return <ParamRow label={b.label ?? ''}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{r.text}</span></ParamRow>
    if (b.kind === 'divider' || b.kind === 'group') return <div className="text-sm" style={{ color: 'var(--text-muted)', fontWeight: 600, margin: '8px 0 4px' }}>{b.label}</div>
    if (b.kind === 'estimate') {
      if (!modelPath) return <Banner tone="muted">Pick a model to see the memory estimate.</Banner>
      if (!isGguf) return <Banner tone="warning">The memory estimate reads GGUF models only.</Banner>
      if (!budget) return <Banner tone="muted">Memory figures of this machine are not available yet.</Banner>
      const total = budget.weightMB + budget.vramKV + budget.computeBufferMB + budget.overheadMB
      const over = budget.freeVRAMMB > 0 && total > budget.freeVRAMMB
      return (
        <Banner tone={over ? 'warning' : 'info'}>
          {b.label ? `${b.label}: ` : 'Estimated memory: '}{gb(total)} GB (weights {gb(budget.weightMB)}, KV cache {gb(budget.vramKV)}, buffers {gb(budget.computeBufferMB + budget.overheadMB)}) of {gb(budget.freeVRAMMB)} GB VRAM{perLayerEmbdMB > 0 ? `, plus ${gb(perLayerEmbdMB)} GB n-gram table read from disk` : ''}. Modelled on llama.cpp.
        </Banner>
      )
    }
    return null
  }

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
      onHostChange={v => update(null, '--host', v)}
      onApiKeyChange={v => update(null, '--api-key', v)}
    />
  )

  const chatUiRow = engineCard?.chatPath ? (
    <ChatUiRow
      engineLabel={def.label} chatPath={engineCard.chatPath} port={effectivePort}
      checked={args[ENGINE_CHAT_UI_KEY] === true} onChange={on => update(null, ENGINE_CHAT_UI_KEY, on)}
    />
  ) : null

  // Custom Arguments: the flags the card lists move into their own controls on import, the flags the launch
  // gives Template values to are left out of the command, and the rest stay as typed.
  const customArgsText = typeof args[CUSTOM_ARGS_KEY] === 'string' ? (args[CUSTOM_ARGS_KEY] as string) : ''
  const customSchema = useMemo(() => engineCard ? { version: '1', categories: engineCard.params?.categories ?? [] } : null, [engineCard])
  const customReserved = useMemo(() => engineCard ? cardReservedFlags(engineCard) : undefined, [engineCard])
  function importCustomArgs() {
    const res = importSupportedArgs(customArgsText, args, customSchema, true, customReserved)
    if (res.imported.length === 0) return
    const next = { ...res.args }
    if (res.text === '') delete next[CUSTOM_ARGS_KEY]
    else next[CUSTOM_ARGS_KEY] = res.text
    commit(next)
  }
  const customArgsBlock = (
    <CustomArgsEditor
      value={customArgsText} schema={customSchema} disabled={disabled} onChange={v => update(null, CUSTOM_ARGS_KEY, v)} onImport={importCustomArgs}
      reserved={customReserved}
      reservedNote={customReserved && customReserved.size > 0 ? ` Flags marked in orange (${[...customReserved].join(', ')}) are set by the Template itself and left out of the command.` : undefined}
    />
  )

  // The same per-Template switch llama.cpp Templates have, for engines whose card describes checkpoints.
  const checkpointMode = (args['__checkpointMode'] as string) || 'follow'
  const checkpointBlock = (
    <SegmentedToggle
      label="Automatic checkpoint saving:" disabled={disabled} value={checkpointMode}
      options={[{ value: 'follow', label: 'Follow global' }, { value: 'disabled', label: 'Disabled' }, { value: 'enabled', label: 'Enabled' }]}
      onChange={v => update(null, '__checkpointMode', v === 'follow' ? null : v)}
    />
  )

  // Common view: the parameters the card marks common (with none marked there is no such view).
  const commonArgs = useMemo(() => (engineCard ? commonArgsOf(engineCard) : new Set<string>()), [engineCard])
  const hasCommon = commonArgs.size > 0
  const commonOnly = hasCommon && paramViewMode === 'common' && !layoutEditing

  const blocksFor = (section: string): { id: string; title: string; node: React.ReactNode }[] => {
    const out: { id: string; title: string; node: React.ReactNode }[] = []
    ;(engineCard?.params?.blocks ?? []).forEach(b => {
      // A composite block takes the place of parameters the list hides, so "after" one of them has no row to follow.
      const at = BLOCK_COMPONENTS[b.kind] && typeof b.at === 'object' ? 'start' : (b.at ?? 'start')
      if (at !== 'start' || (b.section ?? firstCategory) !== section) return
      if (commonOnly && BLOCK_COMPONENTS[b.kind] && !blockInCommon(b, commonArgs)) return
      const node = blockNode(b)
      if (node) out.push({ id: `card:${b.id}`, title: b.label ?? b.id, node })
    })
    ;(resolved?.warnings ?? []).forEach((w, i) => {
      if (w.at === section) out.push({ id: `card:warn-${i}`, title: 'Notice', node: <Banner tone={w.tone}>{w.text}</Banner> })
    })
    return out
  }

  // Sections as the card groups them (params.sections; left out, one per category), minus the rows it hides.
  const [searchQuery, setSearchQuery] = useState('')
  const query = layoutEditing ? '' : searchQuery.trim().toLowerCase()
  const visibleSections = buildParamSections(
    (engineCard?.params?.categories || []).map(cat => ({ ...cat, commands: cat.commands.filter(c => !SERVER_ARGS.includes(c.arg)) })),
    { query: '', full: true, common: commonArgs, sections: engineCard?.params?.sections, hidden: engineCard?.params?.hidden }
  ).filter(sec => sec.rows.length > 0 || (engineCard?.params?.blocks ?? []).some(b => (b.section ?? firstCategory) === sec.key))
  const layoutSections: LayoutSection<CommandParam>[] = [
    { key: 'card-server', title: 'Server', rows: [], blocks: [{ id: 'server', title: 'Server', node: serverBlock }, ...(engineCard?.chatPath ? [{ id: 'chat-ui', title: 'Chat UI', node: chatUiRow }] : [])], hideTitle: true },
    ...visibleSections.map(sec => ({ key: sec.key, title: sec.title, icon: CATEGORY_ICONS[sec.icon] ?? CATEGORY_ICONS.Sliders, rows: sec.rows, blocks: blocksFor(sec.key).filter(b => !query || b.title.toLowerCase().includes(query)) })),
    ...(engineCard?.checkpoints ? [{ key: 'card-checkpoints', title: 'KV Cache Checkpoints', icon: CATEGORY_ICONS.Database, rows: [] as CommandParam[], blocks: [{ id: 'checkpoints', title: 'KV Cache Checkpoints', node: checkpointBlock }] }] : []),
    { key: 'card-custom-args', title: 'Custom Arguments', icon: CATEGORY_ICONS.Wrench, hideTitle: true, rows: [], blocks: [{ id: 'custom-args', title: 'Custom Arguments', node: customArgsBlock }] }
  ]

  const header = disabled && card?.status === 'running' ? (
    <div className="cpu-info-banner">
      <Lock size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
      Parameters are locked while the model is running. Stop it first to make changes.
    </div>
  ) : null

  const launcher = engineCard ? cardLauncherFile(engineCard, /win/i.test(navigator.platform) ? 'win32' : 'linux') : null
  const presets = engineCard?.params?.presets ?? []
  const hiddenRows = useMemo(() => {
    const out = new Set<string>([...(resolved?.hidden ?? []), ...blockArgs])
    for (const cat of engineCard?.params?.categories ?? []) for (const c of cat.commands) {
      if (commonOnly && !commonArgs.has(c.arg)) out.add(c.arg)
      if (query && ![c.label, c.arg, c.short ?? ''].some(t => t.toLowerCase().includes(query))) out.add(c.arg)
    }
    return out
  }, [resolved, blockArgs, commonOnly, commonArgs, engineCard, query])
  const topWarnings = (resolved?.warnings ?? []).filter(w => !w.at)
  return (
    <div>
      {headerPortalTarget ? createPortal(header, headerPortalTarget) : header}
      {def.missing && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>
          The engine card for "{engine}" is not loaded, so this Template cannot start. Add the card in Settings &gt; Engines &gt; Engine Cards, or pick another engine for the Template.
        </div>
      )}
      {!def.missing && !build && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>
          {def.label} is not installed. Put the engine in the "{engineCard?.engine.folder}" folder inside the engines folder (Settings &gt; Engines &gt; Engine Cards &gt; Open engine folder).
        </div>
      )}
      {presets.length > 0 && engineCard && (
        <PresetRoleToggle presets={presets} active={activePresetId} disabled={disabled} onApply={p => commit(applyPreset(engineCard, p, args, ctx))} />
      )}
      {hasCommon && !layoutEditing && (
        <SegmentedToggle
          label="Parameters:" disabled={disabled} value={paramViewMode}
          options={[{ value: 'common', label: 'Common' }, { value: 'full', label: 'Full' }]}
          onChange={v => setParamViewMode(v as 'common' | 'full')}
        />
      )}
      {presets.some(p => !p.role) && engineCard && (
        <CardPresetBar presets={presets.filter(p => !p.role)} active={activePresetId} disabled={disabled} onApply={p => commit(applyPreset(engineCard, p, args, ctx))} />
      )}
      {topWarnings.map((w, i) => <Banner key={i} tone={w.tone}>{w.text}</Banner>)}
      {(resolved?.missing ?? []).map(m => <Banner key={m.arg} tone="warning">{m.message}</Banner>)}
      <ParamSearchBox value={searchQuery} onChange={setSearchQuery} disabled={layoutEditing} />
      <LayoutSections engine={engine} sections={layoutSections} editing={layoutEditing} hiddenRows={hiddenRows} renderRow={renderRow} />
      {preview.error && <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{preview.error}</div>}
      {preview.tokens.length > 0 && <CommandPreview program={launcher ?? 'launcher'} tokens={preview.tokens} />}
    </div>
  )
}
