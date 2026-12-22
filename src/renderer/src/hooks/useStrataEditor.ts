import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import { type PreviewToken } from '../components/CommandPreview'
import { strataInfoFor, strataVisionReader } from '../../../shared/strata'
import { defaultContextFor } from '../../../shared/cardGlobals'
import { estimateStrataMemoryFor, strataQuickContext } from '../../../shared/strataMemory'
import type { CommandsSchema, StrataSettings, Template } from '../../../shared/types'
import { type EngineId } from '../../../shared/engines'
import {
  buildStrataArgv, buildStrataQuickBaseline, strataDefaults, strataLaunchSource, strataLaunchWarnings, strataReservedFor,
  STRATA_BASE_CONTEXT, STRATA_NATIVE_CONTEXT
} from '../../../shared/strata'
import { resolveEngineBackend } from '../utils/engineBackends'
import { syncYarnAuto } from '../../../shared/yarnAuto'
import { applyPresetTo, resolveCard } from '../../../shared/cardRules'
import { CUSTOM_ARGS_KEY, importSupportedArgs } from '../../../shared/customArgs'
import { buildModelContext, emptyCardContext, type CardContext } from '../../../shared/cardContext'
import { ladderUpTo } from '../utils/contextFormat'
import { markTemplateSavePending, markTemplateSaveDone } from '../utils/templateSync'
import { activeServerOverrides } from '../utils/templatePort'
import { nativeCardOf } from '../utils/engineCards'

// The state, effects and derived values of the Strata editor: defaults, the quick plan, the memory estimate, the
// preset baseline, the command preview and the writes to the Template. The component only draws what this returns.

export interface StrataEditorProps {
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

// Slider ceiling while Automatic YaRN scaling control is on, as in the llama.cpp
// editor.
const CTX_YARN_MAX = 2097152

// A comparison that treats 2048 and "2048" alike.
function same(a: unknown, b: unknown): boolean {
  return String(a ?? '') === String(b ?? '')
}

export function useStrataEditor({
  engine, templateId, args, onChange, modelPathFallback, serverPortFallback, onServerPortChange,
  disabled: disabledProp, backendKey: backendKeyProp, headerPortalTarget, layoutEditing = false
}: StrataEditorProps) {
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
  const nativeCtx = meta?.contextLength > 0 ? meta.contextLength : STRATA_NATIVE_CONTEXT
  const rec = strataDefaults({ variant, family, vramTotalGb, ramTotalGb, vision })
  const effectiveCtx = Number(args['--context']) || Number(rec['--context'])
  const defaults: Record<string, string | number> = { ...strataDefaults({ variant, family, vramTotalGb, ramTotalGb, vision, context: effectiveCtx, nativeContext: nativeCtx }) }
  // The identity fields default to what was detected, not to a pick.
  if (verdict?.family) defaults['--family'] = verdict.family; else delete defaults['--family']
  if (verdict?.model) defaults['--model'] = verdict.model; else delete defaults['--model']

  const effective = (arg: string) => args[arg] ?? defaults[arg]

  // ----- Quick context -----
  // As on llama.cpp for a MoE model: the longest context the memory plan says fits, up to the
  // model's own. Setup judges on installed memory, so this does too; a value that followed the
  // free memory would move with whatever else is running. Null where no plan covers the model.
  const quickPlan = {
    family, variant, weights: meta?.strataWeights ?? null,
    kv: String(effective('--kv')), vision, kvStreaming: String(effective('--kv-streaming')), lowRam: String(effective('--low-ram')),
    reserveMib: Number(effective('--vram-reserve-mib')), parallel: Number(effective('--parallel')) || 1,
    drafter: String(effective('--drafter')), backend: String(effective('--backend')), mtp: String(effective('--mtp')),
    vramGb: vramTotalGb, ramGb: ramTotalGb, ramTotalGb
  }
  const planKnown = engine === 'strata' && estimateStrataMemoryFor({ ...quickPlan, context: STRATA_BASE_CONTEXT }) !== null
  // Overrides > Default Context caps what Quick asks for (0: leave it to Strata).
  const quickDefault = defaultContextFor(modelDefaults, !!meta?.isMoe || (meta?.expertCount || 0) > 0, meta?.contextLength)
  const quickContext = quickDefault === 0 ? 0 : Math.min(strataQuickContext(meta?.contextLength, planKnown ? quickPlan : null), quickDefault)

  // A new Template starts under Quick without a context: the model's weights, which the plan needs,
  // are read after the form opens. Quick fills it in once they are known; FULL AUTO leaves the
  // context to Strata.
  useEffect(() => {
    if (disabled || argsRef.current.__lastPreset !== 'quick' || !meta || meta.strataWeights === undefined) return
    const cur = argsRef.current
    if (cur['--context'] !== undefined && cur['--context'] !== '') return
    if (quickContext === 0) return
    commit({ ...cur, '--context': quickContext })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, meta?.strataWeights, quickContext, args.__lastPreset])

  // ----- Presets (same model as the llama.cpp editor) -----
  // A Template saved before Manual was removed (marker 'clear') is FULL AUTO.
  const preset: Preset = args.__lastPreset === 'quick' ? 'quick' : 'fullauto'
  const quickArgs = buildStrataQuickBaseline({ contextLength: meta?.contextLength, family, context: quickContext, defaultContext: quickDefault })
  // The value a field has in the SELECTED preset: its explicit value there,
  // else the engine default.
  const baselineOf = (arg: string) => (preset === 'quick' && quickArgs[arg] !== undefined ? quickArgs[arg] : defaults[arg])
  const isChanged = (arg: string) => !same(effective(arg), baselineOf(arg))

  // The presets are the card's. FULL AUTO sends only the model's identity (every value is left to the
  // engine's own recommendation) and Quick carries over the shared baseline; both keep host and API key,
  // which say where the server is reachable.
  function applyCardPreset(id: string) {
    const presets = schema?.layout?.presets ?? []
    const target = presets.find(p => p.id === id)
    if (!target || !schema) return
    const platform = /win/i.test(navigator.platform) ? 'win32' : /mac/i.test(navigator.platform) ? 'darwin' : 'linux'
    const ctx: CardContext = { ...emptyCardContext(platform), args, model: buildModelContext(modelPath, meta), overrides: { ...emptyCardContext(platform).overrides, defaultContext: quickDefault }, app: { engineFamily: () => family, fitContext: () => (planKnown ? quickContext : null) } }
    commit(applyPresetTo(schema.categories, presets, target, args, ctx))
  }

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
  const [searchQuery, setSearchQuery] = useState('')

  // Custom Arguments: flags the card lists are moved into their own controls on import; the rest stay as typed.
  const customArgsText = typeof args[CUSTOM_ARGS_KEY] === 'string' ? (args[CUSTOM_ARGS_KEY] as string) : ''
  const customReserved = useMemo(() => strataReservedFor(schema), [schema])
  function setCustomArgsText(v: string) {
    const next = { ...args }
    if (v === '') delete next[CUSTOM_ARGS_KEY]
    else next[CUSTOM_ARGS_KEY] = v
    commit(next)
  }
  function importCustomArgs() {
    const res = importSupportedArgs(customArgsText, args, schema, true, customReserved)
    if (res.imported.length === 0) return
    const next = { ...res.args }
    if (res.text === '') delete next[CUSTOM_ARGS_KEY]
    else next[CUSTOM_ARGS_KEY] = res.text
    commit(next)
  }

  // The card's rules, read for their notices. A rule names the generic switches (--yarn-auto, --ctx-2x), which this
  // editor keeps under its own keys.
  const nativeCard = nativeCardOf(engine)
  const ruleWarnings = useMemo(() => {
    if (!nativeCard) return []
    const platform = /win/i.test(navigator.platform) ? 'win32' : /mac/i.test(navigator.platform) ? 'darwin' : 'linux'
    const ruleArgs = { ...args, '--context': effectiveCtx, '--yarn-auto': yarnAuto, '--ctx-2x': ctxUse2x }
    const ruleCtx: CardContext = { ...emptyCardContext(platform), args: ruleArgs, model: buildModelContext(modelPath, meta) }
    return resolveCard(nativeCard, ruleArgs, ruleCtx).warnings
  }, [nativeCard, args, effectiveCtx, yarnAuto, ctxUse2x, modelPath, meta])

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
        drafter: String(effective('--drafter')), backend: String(effective('--backend')), mtp: String(effective('--mtp')),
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
              : flag === '--data-dir' ? 'Added from Settings > Engines > Strata > Data folder'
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

  return {
    cards,
    paramViewMode,
    setParamViewMode,
    card,
    disabled,
    port,
    meta,
    verdict,
    schema,
    commit,
    nativeCtx,
    effectiveCtx,
    defaults,
    preset,
    isChanged,
    applyCardPreset,
    update,
    reset,
    searchQuery,
    setSearchQuery,
    ruleWarnings,
    customArgsText,
    setCustomArgsText,
    importCustomArgs,
    customReserved,
    ctxUse2x,
    yarnAuto,
    ctxSliderMax,
    ctxLadder,
    useCurrent,
    vramGb,
    ramGb,
    estimate,
    shardsMissing,
    guardWarning,
    serverOverrides,
    launchWarnings,
    preview,
    catalogOptions,
    changeFamily,
    engine,
    templateId,
    args,
    onServerPortChange,
    layoutEditing,
    headerPortalTarget
  }
}
