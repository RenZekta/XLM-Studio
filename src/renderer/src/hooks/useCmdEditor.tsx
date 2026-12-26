import { useMemo, useState, useEffect, useRef } from 'react'
import { useStore } from '../store/useStore'
import type { CommandParam, Template } from '../../../shared/types'
import { modelEntryHasPath } from '../../../shared/ggufShards'
import { type PreviewToken } from '../components/CommandPreview'
import { useVramBudget, computeAutoFillContext, estimateMoeDefaultContext } from '../hooks/useVramBudget'
import { formatWithSpaces } from '../utils/contextFormat'
import { resolveLlamaTarget, resolveEngineBackend } from '../utils/engineBackends'
import { defaultContextFor } from '../../../shared/cardGlobals'
import { reservedSystemRam } from '../../../shared/ramReserve'
import { buildQuickEngineBaseline, computeRecommendedThreads, defaultKvQuantFor, defaultKvQuantVFor, SAMPLING_KEYS, SAMPLING_PRESET_MARKER } from '../../../shared/presetBaselines'
import { buildParamSections } from '../../../shared/paramSections'
import { applyPresetTo } from '../../../shared/cardRules'
import { contextState } from '../../../shared/ctxState'
import { buildModelContext, buildSystemContext, emptyCardContext, type CardContext } from '../../../shared/cardContext'
import { syncYarnAuto } from '../../../shared/yarnAuto'
import { forkOnlyArgs } from '../../../shared/backendForks'
import { markTemplateSavePending, markTemplateSaveDone } from '../utils/templateSync'
import { activeServerOverrides } from '../utils/templatePort'
import { CUSTOM_ARGS_KEY, parseCustomArgs, importSupportedArgs } from '../../../shared/customArgs'
import { getMmprojOffloadMode, resolveMmprojOffloadToRam } from '../../../shared/mmprojOffload'
import { SPEC_DRAFT_K_ARG, SPEC_DRAFT_V_ARG, isSpecDraftActive, resolveKvBackfill, applySpecDraftKvDefaults } from '../../../shared/specDraftKv'
import { detectBackendRuntimeType, defaultVramOverheadForBackend, DEFAULT_RAM_OVERHEAD_MB, type BackendRuntimeType } from '../../../shared/backendOverhead'

// The state, effects and derived values of the llama.cpp editor: the memory and VRAM budget, the presets, the
// context and speculation state, the command preview and the writes to the Template. The component draws what this returns.

export interface CmdEditorProps {
  templateId?: string
  args: Record<string, any>
  onChange?: (args: Record<string, any>) => void
  modelPathFallback?: string
  serverPortFallback?: number
  // Receives the Server block's port edits when the Template is not saved yet
  // (CreateModal keeps the port in its own state); a card's editor writes the
  // port to the Template itself.
  onServerPortChange?: (port: number) => void
  disabled?: boolean
  // Edit Layout is on: the list is arranged by dragging, so it ignores the search and the Common/Full filter.
  layoutEditing?: boolean
  // The Template's own pinned backend selection (its Backend Version
  // dropdown), when known before it's saved to a Template on disk --
  // CreateModal tracks this as local state while creating/editing, so it
  // passes it through explicitly. When omitted, this falls back to the
  // matching card's own template.backendKey/backendVersion (ModelCard's
  // usage, where the Template is already saved). Either way, an unset value
  // ("Default (active)") means "follow the global active backend", exactly
  // like actually launching this Template does -- see targetBackend's
  // resolution in ModelCard.tsx's handleRunToggle, mirrored below.
  backendKey?: string | null
  backendVersionName?: string | null
  // Pins the specific GPU-runtime variant (vulkan, cuda-12.4, rocm, ...) --
  // needed alongside backendKey/backendVersionName because those two alone
  // stopped being a unique identity once multi-backend-type support shipped
  // (the same fork+version can exist under several type folders at once).
  // Same omitted-means-"fall back to the saved card's own template field"
  // rule as the other two.
  backendType?: string | null
  // CreateModal wants the Settings/Parameters
  // toggles + CPU/model/Free-VRAM info banners to always be visible above the
  // collapsible "Advanced Parameters" section, not hidden inside it. Rather
  // than duplicate that JSX (and its state/hooks) in CreateModal, CmdParamsEditor
  // stays the single source of truth and portals that header block into a DOM
  // node CreateModal renders outside the collapsible area. When this isn't
  // provided (e.g. ModelCard's usage, which has no such split), the header
  // renders inline in its normal position as before.
  headerPortalTarget?: HTMLElement | null
}

export function useCmdEditor({
  templateId, args, onChange, modelPathFallback, serverPortFallback, onServerPortChange, disabled: disabledProp, backendKey: backendKeyProp, backendVersionName: backendVersionProp, backendType: backendTypeProp, headerPortalTarget, layoutEditing = false
}: CmdEditorProps) {
  const {
    commandsSchema: activeCommandsSchema, updateCard, cards, models, cpuInfo,
    ggufMetadata, setGgufMetadata, activeBackend, backends, engineGlobals,
    paramViewMode, setParamViewMode,
    setPresetMode, modelDefaults, samplingPresets, baseUrlOverride, vramInfo, systemRam
  } = useStore()
  const [searchQuery, setSearchQuery] = useState('')
  // Vertical-stack command preview toggle.
  const [showMemoryEngineControl, setShowMemoryEngineControl] = useState(false)

  const card = templateId ? cards.find(c => c.template.id === templateId) : null
  const isRunning = card?.status === 'running'
  const disabled = disabledProp || isRunning

  // The backend THIS Template will actually run on: its own pinned
  // selection (Backend Version dropdown, whether passed live from
  // CreateModal's local state or already committed to a saved card's
  // template) if set, else the sidebar's global active backend --
  // mirroring targetBackend's resolution in ModelCard.tsx's
  // handleRunToggle exactly, so backend-dependent defaults (KV cache
  // quant types below) match what will actually launch instead of always
  // tracking the global backend regardless of a per-Template override.
  const effectiveBackendKey = backendKeyProp !== undefined ? backendKeyProp : card?.template.backendKey
  const effectiveBackendVersionName = backendVersionProp !== undefined ? backendVersionProp : card?.template.backendVersion
  const effectiveBackendType = backendTypeProp !== undefined ? backendTypeProp : card?.template.backendType
  const effectiveBackend = useMemo(() => {
    // The Template's own pin (repo, backend type, then version), else the global
    // selection. When the pinned backend is gone the nearest build of its repo is
    // shown rather than the global one, which is another engine.
    const pin = { backendKey: effectiveBackendKey, backendType: effectiveBackendType, backendVersion: effectiveBackendVersionName }
    return resolveLlamaTarget(pin, backends, activeBackend, engineGlobals).build
      ?? resolveEngineBackend('llama.cpp', pin, backends, activeBackend, engineGlobals)
      ?? activeBackend
  }, [effectiveBackendKey, effectiveBackendVersionName, effectiveBackendType, backends, activeBackend, engineGlobals])

  // The store's schema belongs to the sidebar's active backend. A Template
  // pinned to another fork needs that fork's own schema, or its fork-only
  // params are hidden and its KV cache types look invalid. Until the pinned
  // fork's schema arrives nothing is shown rather than the wrong one.
  const schemaBackendKey = effectiveBackend?.backendKey
  const needsOwnSchema = !!schemaBackendKey && schemaBackendKey !== activeBackend?.backendKey
  const [ownSchema, setOwnSchema] = useState<{ key: string; schema: typeof activeCommandsSchema } | null>(null)
  useEffect(() => {
    if (!needsOwnSchema || !schemaBackendKey) return
    let cancelled = false
    window.api.getCommands(schemaBackendKey).then(schema => {
      if (!cancelled) setOwnSchema({ key: schemaBackendKey, schema })
    })
    return () => { cancelled = true }
  }, [needsOwnSchema, schemaBackendKey])
  const commandsSchema = !needsOwnSchema
    ? activeCommandsSchema
    : (ownSchema && ownSchema.key === schemaBackendKey ? ownSchema.schema : null)

  // Keep a ref mirroring the latest `args` prop. Async
  // callbacks (e.g. the speculation/MTP file-scan below) close over `args` as
  // of the render in which the effect fired. If the scan takes a while and the
  // parent's args change in the meantime (e.g. Quick preset finishing its own
  // commit), committing `{ ...args, ... }` from the stale closure would revert
  // those newer fields — silently discarding them and, from the user's
  // perspective, making the auto-selected MTP mode "not stick" or other Quick
  // settings mysteriously disappear. Reading argsRef.current at commit time
  // instead always bases the patch on the latest known args.
  const argsRef = useRef(args)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => { argsRef.current = args }, [args])

  // Flush safeguard for the debounced inline-edit save in commit() above:
  // if the card collapses or this editor unmounts while a save is still
  // pending (within its 400ms debounce window), fire it immediately instead
  // of letting the stale timeout resolve on its own later — and definitely
  // instead of losing it if the app quits before the timeout ever fires.
  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current)
        saveTimeoutRef.current = null
        if (templateId) {
          const latestCard = useStore.getState().cards.find(c => c.template.id === templateId)
          if (latestCard) {
            Promise.resolve(window.api?.saveTemplate?.(latestCard.template))
              .catch(() => {})
              .finally(() => markTemplateSaveDone(templateId))
          } else markTemplateSaveDone(templateId)
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId])


  // On mount, for a NEW template (no templateId, args empty or only
  // sampling-seeded), auto-apply the Quick preset so the engine baselines
  // (threads/batch/flash-attn/etc.) are actually set — not just visually
  // selected. The starred sampling preset's values are seeded by CreateModal and
  // preserved (handleQuickPreset sets temperature/top-p/etc. which the starred
  // preset may have already set; we merge so the starred values win if present).
  const autoAppliedRef = useRef(false)
  useEffect(() => {
    if (autoAppliedRef.current) return
    if (templateId) { autoAppliedRef.current = true; return }  // editing existing — don't auto-apply
    // New template: check if args are empty or only have sampling values.
    const hasEngineArgs = Object.keys(args).some(k =>
      !k.startsWith('__') && !SAMPLING_KEYS.includes(k)
    )
    if (!hasEngineArgs && !disabled) {
      autoAppliedRef.current = true
      // Apply Quick baseline, but PRESERVE any starred-preset sampling values
      // that CreateModal already seeded (don't overwrite them with LM Studio defaults).
      handleQuickPreset()
    } else {
      autoAppliedRef.current = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId, disabled])

  // Resolve the effective model path (for metadata + mmproj + speculation).
  const effectiveModelPath = card?.template.modelPath || modelPathFallback || ''
  const modelGroup = useMemo(() => {
    if (!effectiveModelPath) return null
    return models.find(g => g.models.some(m => modelEntryHasPath(m, effectiveModelPath))) || null
  }, [models, effectiveModelPath])
  // Every projector found next to the model, best first. The one in use is the
  // one the Template already points at when it is among them (the user picked
  // it, or it was picked before), else the best: so the automatic mode keeps a
  // choice and falls back to the best when the chosen file is gone.
  const detectedMmprojs = useMemo(() => modelGroup?.mmprojs ?? (modelGroup?.mmproj ? [modelGroup.mmproj] : []), [modelGroup])
  const detectedMmproj = detectedMmprojs.find(m => m.path === args['--mmproj']) ?? detectedMmprojs[0] ?? null

  // Load GGUF metadata when model changes.
  useEffect(() => {
    if (!effectiveModelPath || disabled) return
    const cached = ggufMetadata[effectiveModelPath]
    if (cached) return
    window.api?.getGgufMetadata?.(effectiveModelPath).then(meta => {
      if (meta) setGgufMetadata(effectiveModelPath, meta)
    }).catch(() => {})
  }, [effectiveModelPath, disabled, ggufMetadata, setGgufMetadata])

  const meta = effectiveModelPath ? ggufMetadata[effectiveModelPath] : null
  const blockCount = meta?.blockCount || 0    // 0 = unknown → fallback to 120
  const contextLength = meta?.contextLength || 0  // 0 = unknown → fallback to 131072
  const expertCount = meta?.expertCount || 0
  const isMoe = meta?.isMoe || expertCount > 0
  // Overrides > Default Context: what a new Template's Quick asks for (0: leave it to llama.cpp).
  const quickDefaultContext = defaultContextFor(modelDefaults, !!isMoe, meta?.contextLength)

  // CPU info: physical cores for thread slider max + recommended (50% by
  // default, or the Settings "Recommended CPU Threads override" percentage
  // if enabled — both go through computeRecommendedThreads for consistency).
  const cpuThreadsOverridePercent = modelDefaults.cpuThreadsOverrideEnabled ? modelDefaults.cpuThreadsOverridePercent : null
  const recommendedThreads = computeRecommendedThreads(cpuInfo, cpuThreadsOverridePercent)

  // `presetMode`
  // is a SINGLE GLOBAL store field shared across every open template/card, so
  // it only ever reflects whichever preset button was clicked MOST RECENTLY
  // ANYWHERE in the app — not necessarily anything to do with the template
  // currently being viewed. Opening a different template (or a fresh new
  // one, whose args were seeded synchronously without ever calling
  // setPresetMode) left the toggle showing a stale leftover value. Derive the
  // displayed/effective mode from THIS template's own args instead — scoped
  // per-template so it can't leak across cards, unlike the old global field.
  //
  // The FIRST version of this derivation used
  // `__ignoreCtxOverride === true` as the Quick-vs-FullAuto discriminator —
  // but that flag is ALSO an independent, directly user-toggleable checkbox
  // ("Ignore Minimum Auto Fit Context length Override"), not something exclusive to FULL
  // AUTO. So manually turning that checkbox on (with no preset button
  // clicked at all) made the toggle jump to showing FULL AUTO — backwards
  // from the intended relationship ("FULL AUTO turns ON Ignore Override",
  // not "Ignore Override implies FULL AUTO"). Track an explicit per-template
  // marker instead (`__lastPreset`, set by the three preset handlers when
  // actually clicked) as the primary source of truth; only fall back to the
  // "--threads unset → clear" heuristic for templates that predate this
  // marker (e.g. edited before this fix, so never had it set at all).
  const derivedPresetMode: 'quick' | 'fullauto' | 'clear' =
    (args['__lastPreset'] === 'quick' || args['__lastPreset'] === 'fullauto' || args['__lastPreset'] === 'clear')
      ? args['__lastPreset']
      : (args['--threads'] === undefined ? 'clear' : 'quick')

  // GPU layers slider max = block_count (fallback 120).
  const gpuLayersMax = blockCount > 0 ? blockCount : 120
  // Per-preset context-fill toggles + memory overhead.
  // (Moved up from below so the YaRN auto-scale logic right after it can see it.)
  // The context state (YaRN scaling, the slider's end, ...), shared with the context row.
  const { ignoreCtxOverride, globalYarnUpscale, effectiveYarnAutoScale } =
    contextState(args, modelDefaults, contextLength)
  // Per-preset "Ignore Base URL Override" — same shape as ignoreCtxOverride:
  // when ON, this preset launches on its own --port/--host/--api-key and is
  // never redirected onto the global Base URL Override's port.
  const ignoreBaseUrlOverride = args['__ignoreBaseUrlOverride'] === true

  // VRAM budget calculation.
  // The per-layer embedding table (the n-gram table) is a row lookup the CPU reads from the file: the estimates
  // leave it out of the weights and the banner shows it apart.
  const perLayerEmbdMB = Math.min(meta?.perLayerEmbdMB || 0, meta?.fileSizeMB || 0)
  const modelSizeMB = (meta?.fileSizeMB || 0) - perLayerEmbdMB
  const mmprojEnabled = args['--mmproj'] !== undefined && args['--mmproj'] !== '' && args['--mmproj'] !== false
  const mmprojSizeMB = detectedMmproj ? Math.round(detectedMmproj.size / (1024 * 1024)) : 0
  const currentCtx = args['--ctx-size'] !== undefined && args['--ctx-size'] !== '' ? Number(args['--ctx-size']) : 32768
  // Default KV cache quant depends on the backend (TurboQuant fork →
  // K=turbo4 / V=turbo3, otherwise q8_0/q8_0). The user can override per-
  // template via --cache-type-k/v.
  // Llama.cpp silently upgrades K to q8_0 when K/V
  // quant types are too asymmetric (a quality-preserving safety fallback).
  // turbo4 on K stays safely above that asymmetry threshold, so K defaults
  // to turbo4 while V defaults to turbo3 — the lighter V-only quant is what
  // actually buys back the VRAM/context headroom TurboQuant is for, without
  // silently triggering llama.cpp's K fallback the way an all-turbo3 pair did.
  const defaultKvQuantK = defaultKvQuantFor(effectiveBackend?.backendKey)
  const defaultKvQuantV = defaultKvQuantVFor(effectiveBackend?.backendKey)
  const kvQuantK = (typeof args['--cache-type-k'] === 'string' && args['--cache-type-k']) ? String(args['--cache-type-k']) : defaultKvQuantK
  const kvQuantV = (typeof args['--cache-type-v'] === 'string' && args['--cache-type-v']) ? String(args['--cache-type-v']) : defaultKvQuantV
  // Per-preset context-fill toggle + memory overhead.
  // (ignoreCtxOverride itself now declared above, near the YaRN logic that needs it.)
  const autoCtxFill = (args['__autoCtxFill'] as 'off' | 'auto') || 'off'
  // VRAM/RAM Overhead — on by default (see buildQuickEngineBaseline), each
  // independently adjustable or disable-able. VRAM defaults to a backend-
  // runtime-aware estimate (CUDA/ROCm/Vulkan; see backendOverhead.ts) when
  // no explicit value is stored yet (e.g. a Template predating this split,
  // or not created via Quick) — RAM defaults to a flat, backend-independent
  // estimate in the same situation.
  const vramOverheadEnabled = args['__vramOverheadEnabled'] === true
  const vramOverheadDefault = defaultVramOverheadForBackend(detectBackendRuntimeType(effectiveBackend))
  const vramOverheadStored = args['__vramOverheadMB']
  const vramOverheadIsSet = vramOverheadStored !== undefined && vramOverheadStored !== null && vramOverheadStored !== '' && !isNaN(Number(vramOverheadStored))
  // An explicit 0 is a real, deliberate value here — it must NOT fall back
  // to the backend default the way `Number(x) || default` would (0 is
  // falsy in JS). Only an actually-absent value falls back.
  const vramOverheadMB = vramOverheadEnabled
    ? (vramOverheadIsSet ? Number(vramOverheadStored) : vramOverheadDefault)
    : 0
  const ramOverheadEnabled = args['__ramOverheadEnabled'] === true
  const ramOverheadStored = args['__ramOverheadMB']
  const ramOverheadIsSet = ramOverheadStored !== undefined && ramOverheadStored !== null && ramOverheadStored !== '' && !isNaN(Number(ramOverheadStored))
  const ramOverheadMB = ramOverheadEnabled ? (ramOverheadIsSet ? Number(ramOverheadStored) : DEFAULT_RAM_OVERHEAD_MB) : 0
  // Pass whether AutoFill "Auto" is active so useVramBudget can ignore
  // the selected ctx and check full-fit by speed priority for dense models.
  const autoFillAuto = autoCtxFill === 'auto'
  // Compute the YaRN-scaled effective max context (if RoPE
  // scaling is set to yarn) so the AutoFit guardrail warning doesn't
  // misfire against the model's raw (un-scaled) native context.
  const ropeScalingType = args['--rope-scaling']
  const ropeScaleFactor = Number(args['--rope-scale'])
  const ropeScaledMaxContext = (ropeScalingType === 'yarn' && ropeScaleFactor > 0 && contextLength > 0)
    ? Math.round(contextLength * ropeScaleFactor)
    : undefined
  const vramBudget = useVramBudget({
    modelPath: effectiveModelPath,
    modelSizeMB,
    maxLayers: blockCount,
    contextSize: currentCtx,
    mmprojEnabled,
    mmprojSizeMB,
    kvQuantType: kvQuantK,
    kvQuantTypeV: kvQuantV,
    vramOverheadMB,
    ramOverheadMB,
    autoFillAuto,
    // The minimum does not apply when --fit picks the context.
    ignoreCtxOverride: ignoreCtxOverride || autoFillAuto,
    ropeScaledMaxContext
  })
  // The VRAM-recommended GPU layer count is a display value only (shown in
  // the VRAM banner) — the user must manually set --gpu-layers to use it.
  // Settings never turn themselves on/off, so Quick doesn't force it either.

  // Dense models under Quick/FullAuto just get "all layers" (gpuLayersMax),
  // known synchronously the moment GGUF metadata (blockCount) is available —
  // no need to wait on a VRAM budget calculation. This still needs to be a
  // backfill (not just the button click / buildQuickEngineBaseline) because
  // for a brand-new template metadata usually isn't loaded yet at either of
  // those moments.
  //
  // This used to re-fire and FORCE
  // --gpu-layers back to gpuLayersMax on ANY divergence — including a value
  // the user had deliberately set manually. Since `disabled` is one of this
  // effect's dependencies, it also re-evaluated every time the server
  // stopped (disabled flips true→false), which could silently overwrite a
  // manual edit right after closing the server, with no visible trigger.
  // A backfill must only ever fill in a genuinely UNSET value — never
  // re-enforce a value that's already present, whatever it is. Per the
  // explicit requirement that recommended offload layers only ever get
  // applied by clicking the Apply button (or the preset buttons), this now
  // strictly does nothing once --gpu-layers has any value at all.
  useEffect(() => {
    if (disabled || derivedPresetMode === 'clear' || isMoe) return
    if (!blockCount || blockCount <= 0) return
    const curArgs = argsRef.current
    if (curArgs['--gpu-layers'] === undefined || curArgs['--gpu-layers'] === '') {
      commit({ ...curArgs, '--gpu-layers': gpuLayersMax }, { silent: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, derivedPresetMode, isMoe, blockCount, gpuLayersMax])

  // The equivalent backfill for --ctx-size — Quick/FullAuto set it
  // at click/creation time based on model metadata (native context length,
  // and for MoE, the VRAM+RAM leftover estimate), but that data is USUALLY
  // NOT YET AVAILABLE at either of those moments for a brand-new template
  // (no model picked yet, or its metadata is still loading). Without this
  // effect, a freshly-created MoE template could sit on an unset
  // ("0"/empty, read as unlimited by the VRAM calculator) --ctx-size under a
  // preset that's supposed to guarantee a sensible default — this effect
  // fills it in retroactively once metadata arrives, the same way the
  // --gpu-layers effect above does.
  useEffect(() => {
    if (disabled || derivedPresetMode === 'clear' || !meta?.contextLength || meta.contextLength <= 0) return
    const curArgs = argsRef.current
    // Only backfill when --ctx-size is genuinely unset — never override a
    // value the user (or a prior successful preset application) already set.
    if (curArgs['--ctx-size'] !== undefined && curArgs['--ctx-size'] !== '') return
    if (quickDefaultContext === 0) return
    let target: number
    if (isMoe && vramBudget) {
      target = Math.min(quickDefaultContext, estimateMoeDefaultContext({
        meta, modelSizeMB, kvQuantType: kvQuantK, kvQuantTypeV: kvQuantV,
        freeVRAMMB: vramBudget.freeVRAMMB, freeRAMMB: vramBudget.freeRAMMB,
        vramOverheadMB: vramBudget.overheadMB, ramOverheadMB: vramBudget.ramOverheadMB,
        mmprojSizeMB: mmprojEnabled ? mmprojSizeMB : 0,
        fallback: quickDefaultContext, cap: meta.contextLength
      }))
    } else {
      target = quickDefaultContext
    }
    commit({ ...curArgs, '--ctx-size': target }, { silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, derivedPresetMode, isMoe, meta?.contextLength, quickDefaultContext, vramBudget?.freeVRAMMB, vramBudget?.freeRAMMB, modelSizeMB, kvQuantK, kvQuantV, mmprojEnabled, mmprojSizeMB])

  // While "Automatic YaRN scaling control" is in effect (the template's switch, or the global
  // upscale to AutoFit for a preset that does not ignore the override), RoPE scaling is yarn with
  //   --rope-scale    = target_ctx / native_ctx
  //   --yarn-orig-ctx = native_ctx
  // once the target passes the native context, and none of the three otherwise. The target is the
  // template's --ctx-size, or with the global upscale the larger of that and the AutoFit override.
  // When the control stops, whatever it wrote is cleared (see syncYarnAuto).
  useEffect(() => {
    if (disabled) return
    const nativeCtx = contextLength > 0 ? contextLength : 0
    let targetCtx = currentCtx > 0 ? currentCtx : nativeCtx
    if (globalYarnUpscale) targetCtx = Math.max(targetCtx, modelDefaults.autoFitContextLength)
    const next = syncYarnAuto(argsRef.current, { active: effectiveYarnAutoScale, target: targetCtx, native: nativeCtx, origCtxFlag: true })
    if (next) commit(next, { silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveYarnAutoScale, globalYarnUpscale, currentCtx, contextLength, disabled, modelDefaults.autoFitContextLength])

  // "With (L2/Ltotal) GPU Offload Layers selected, context window of
  // (C2) will fit into the (VRAM/RAM)" — the second Free-VRAM recommendation
  // line. Unlike autoFillResult above (which only runs when AutoFill=Maximum
  // and WRITES --ctx-size), this is a pure read-only projection computed
  // ALWAYS (whenever we have metadata + a VRAM budget) so the line can be
  // shown regardless of which AutoFill mode is active — it answers "if I use
  // (ideally) all my layers on the fastest memory, what's the biggest context
  // I could get", independent of what --ctx-size is currently set to.
  const maxFitResult = (meta && vramBudget) ? computeAutoFillContext({
    meta,
    modelSizeMB,
    maxLayers: blockCount || 120,
    maxContext: effectiveYarnAutoScale ? 2097152 : (contextLength > 0 ? contextLength : 131072),
    kvQuantType: kvQuantK,
    kvQuantTypeV: kvQuantV,
    // vramBudget.vramBudget (not the raw freeVRAMMB) already has the fixed
    // 1024 MB desktop-rendering safety buffer subtracted — using the raw
    // figure here would let this projection promise more than the layer/
    // context recommendation above ever could actually deliver.
    freeVRAMMB: vramBudget.vramBudget,
    freeRAMMB: vramBudget.freeRAMMB,
    mmprojSizeMB: mmprojEnabled ? mmprojSizeMB : 0,
    vramOverheadMB: vramBudget.overheadMB,
    ramOverheadMB: vramBudget.ramOverheadMB,
    isMoe,
    activeExperts: (meta as any)?.expertUsedCount || expertCount || undefined,
    totalExperts: expertCount || undefined
  }) : null

  // ----- mmproj -----
  // "Offload mmproj to RAM": per-Template pin (absent = follow the global Overrides switch). Resolved here once
  // so the block's hint and the command preview agree with what the launch actually does.
  const mmprojOffloadToRam = resolveMmprojOffloadToRam(getMmprojOffloadMode(args), modelDefaults.mmprojOffloadToRam)
  const devBackend = effectiveBackend && !effectiveBackend.engine && effectiveBackend.exe ? { path: effectiveBackend.path, exe: effectiveBackend.exe } : null

  function commit(newArgs: Record<string, any>, opts?: { silent?: boolean; patch?: Partial<Template> }) {
    // Multiple mount-time auto-apply effects (mmproj detection,
    // MTP/speculation detection, Jinja auto-enable, etc.) can become ready
    // and fire within the same synchronous effect flush. Each one calls
    // commit({ ...args, ownKey }) from its own closure over `args`, but
    // since no re-render happens between sibling effects in the same flush,
    // every one of them would otherwise see the same pre-flush `args`
    // snapshot and clobber each other (only the last effect's change would
    // survive). argsRef is updated eagerly here, synchronously, and every
    // auto-apply effect below reads argsRef.current (not `args`) as the base
    // for its patch, so each one builds on whatever the previous one in the
    // same flush already committed.
    argsRef.current = newArgs
    if (onChange) onChange(newArgs)
    else if (templateId) {
      updateCard(templateId, { args: newArgs, ...opts?.patch })
      // This `templateId` branch backs the live editor embedded directly in
      // an expanded card (ModelCard passes `templateId`, not `onChange` —
      // CreateModal's Save button handles its own persistence separately via
      // the `onChange` branch above). updateCard() only writes to the
      // in-memory store, so this also flushes the change to the template's
      // JSON file on disk, debounced (400ms) so rapid consecutive edits
      // (typing in a number field, dragging a slider) settle to one write.
      // The template counts as having an unsaved edit from here until its
      // save settles (see templateSync.ts); a restarted timer is the same edit.
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
      else markTemplateSavePending(templateId)
      const idToSave = templateId
      const silent = !!opts?.silent
      saveTimeoutRef.current = setTimeout(() => {
        saveTimeoutRef.current = null
        const latestCard = useStore.getState().cards.find(c => c.template.id === idToSave)
        if (!latestCard) { markTemplateSaveDone(idToSave); return }
        Promise.resolve(window.api?.saveTemplate?.(latestCard.template, silent ? { silentSync: true } : undefined))
          .catch(() => {})
          .finally(() => markTemplateSaveDone(idToSave))
      }, 400)
    }
  }

  // '--load-mode' backfill: --load-mode is a select, so (per requireValue
  // above) it has no synthetic empty "Default" choice to fall back to — an
  // unset value would just leave the dropdown showing whichever option
  // happens to be first, with nothing actually persisted in args. Ensure it
  // always resolves to a concrete choice matching this app's own opinionated
  // default (mmap+mlock — the historical "both switches on" behavior),
  // regardless of preset mode, so the dropdown's displayed selection always
  // matches what's actually in the template. Never overrides a value that's
  // already set (including 'auto', 'none', etc. — anything the user or a
  // preset already chose).
  useEffect(() => {
    if (disabled) return
    const curArgs = argsRef.current
    if (curArgs['--load-mode'] === undefined || curArgs['--load-mode'] === '') {
      commit({ ...curArgs, '--load-mode': 'mmap+mlock' }, { silent: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled])
  // '--cache-type-k'/'--cache-type-v' backfill: same reasoning as
  // '--load-mode' above (requireValue, so no synthetic empty "Default"
  // choice to fall back to). Resolves to the backend-appropriate baseline
  // (turbo4/turbo3 for the TurboQuant fork, q8_0/q8_0 otherwise) so the
  // dropdown always shows a concrete, diffable value instead of blank.
  //
  // On a backend switch this also has to decide whether the current value
  // still reflects a deliberate choice or was just riding the old
  // backend's default. A value that isn't valid for the new backend's
  // options is always reset (it can no longer be passed to llama-server at
  // all). A value that IS still valid gets reset only if it exactly
  // matched the PREVIOUS backend's default — e.g. it was left on q8_0
  // under stock llama.cpp and the backend switches to the TurboQuant fork,
  // whose default is turbo4/turbo3, not q8_0 — so the template keeps
  // tracking "whatever this backend recommends" instead of freezing at
  // whichever backend happened to be active when the value was last
  // implicitly set. Anything that diverges from the previous backend's
  // default is treated as a deliberate override and survives the switch
  // unchanged (as long as it's still a valid option).
  const specDraftActive = isSpecDraftActive(args)
  const prevKvBackendKeyRef = useRef<string | null | undefined>(effectiveBackend?.backendKey)
  useEffect(() => {
    if (disabled || !commandsSchema) return
    const curArgs = argsRef.current
    const prevBackendKey = prevKvBackendKeyRef.current
    prevKvBackendKeyRef.current = effectiveBackend?.backendKey
    const prevDefaultK = defaultKvQuantFor(prevBackendKey)
    const prevDefaultV = defaultKvQuantVFor(prevBackendKey)
    const findOptions = (arg: string): string[] | undefined => {
      for (const cat of commandsSchema.categories) {
        const cmd = cat.commands.find(c => c.arg === arg)
        if (cmd) return cmd.options
      }
      return undefined
    }
    const newArgs: Record<string, any> = { ...curArgs }
    let changed = false
    const backfill = (arg: string, prevDefault: string, newDefault: string) => {
      const next = resolveKvBackfill(curArgs[arg], findOptions(arg), prevDefault, newDefault)
      if (next !== undefined) { newArgs[arg] = next; changed = true }
    }
    backfill('--cache-type-k', prevDefaultK, defaultKvQuantK)
    backfill('--cache-type-v', prevDefaultV, defaultKvQuantV)
    // The draft model's KV cache tracks the same per-backend defaults, but
    // only exists while a primary speculative method is on; with it off the
    // keys are dropped (they mean nothing without a draft context).
    if (specDraftActive) {
      backfill(SPEC_DRAFT_K_ARG, prevDefaultK, defaultKvQuantK)
      backfill(SPEC_DRAFT_V_ARG, prevDefaultV, defaultKvQuantV)
    } else {
      for (const k of [SPEC_DRAFT_K_ARG, SPEC_DRAFT_V_ARG]) {
        if (newArgs[k] !== undefined) { delete newArgs[k]; changed = true }
      }
    }
    if (changed) commit(newArgs, { silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, defaultKvQuantK, defaultKvQuantV, commandsSchema, effectiveBackend?.backendKey, specDraftActive])

  // Drops fork-only args the effective backend's schema doesn't define.
  // llama-server rejects unknown arguments, and the launch path passes any
  // stored key through even when the schema lacks it, so a Template moved off
  // a fork would otherwise fail to start on a stale --kv-tail-tokens.
  useEffect(() => {
    if (disabled || !commandsSchema) return
    const known = new Set<string>()
    for (const cat of commandsSchema.categories) for (const cmd of cat.commands) known.add(cmd.arg)
    const curArgs = argsRef.current
    const forkArgs = forkOnlyArgs(useStore.getState().trackedBackends)
    const stale = Object.keys(curArgs).filter(k => forkArgs.has(k) && !known.has(k))
    if (stale.length === 0) return
    const newArgs = { ...curArgs }
    for (const k of stale) delete newArgs[k]
    commit(newArgs, { silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, commandsSchema])

  // '__vramOverheadMB' backfill: same "was this riding the old default, or
  // a deliberate override" reasoning as the KV-quant backfill above, but
  // keyed on the backend's RUNTIME TYPE (cuda/rocm/vulkan/cpu) rather than
  // backendKey -- the VRAM overhead default depends on which GPU runtime is
  // in play, not which fork, so switching between two CUDA backends (e.g.
  // stock llama.cpp and the TurboQuant fork, both CUDA) correctly leaves it
  // alone, while switching from a CUDA backend to a Vulkan one updates it.
  // Unlike KV-quant, there's no "invalid option" case here (it's a free
  // number, not a fixed dropdown) and nothing to do while the override is
  // switched off or was never explicitly set in the first place -- an unset
  // value already tracks the live default every render (see vramOverheadMB
  // above), it just doesn't need a backfill into args.
  const prevVramRuntimeTypeRef = useRef<BackendRuntimeType>(detectBackendRuntimeType(effectiveBackend))
  useEffect(() => {
    const prevRuntimeType = prevVramRuntimeTypeRef.current
    const curRuntimeType = detectBackendRuntimeType(effectiveBackend)
    prevVramRuntimeTypeRef.current = curRuntimeType
    if (disabled || prevRuntimeType === curRuntimeType) return
    const curArgs = argsRef.current
    if (curArgs['__vramOverheadEnabled'] !== true) return
    const stored = curArgs['__vramOverheadMB']
    const isSet = stored !== undefined && stored !== null && stored !== '' && !isNaN(Number(stored))
    if (!isSet) return
    const prevDefault = defaultVramOverheadForBackend(prevRuntimeType)
    const newDefault = defaultVramOverheadForBackend(curRuntimeType)
    if (Number(stored) === prevDefault && prevDefault !== newDefault) {
      commit({ ...curArgs, '__vramOverheadMB': newDefault }, { silent: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, effectiveBackend])

  const customArgsText = typeof args[CUSTOM_ARGS_KEY] === 'string' ? (args[CUSTOM_ARGS_KEY] as string) : ''
  function setCustomArgsText(v: string) {
    const newArgs = { ...args }
    if (v === '') delete newArgs[CUSTOM_ARGS_KEY]
    else newArgs[CUSTOM_ARGS_KEY] = v
    commit(newArgs)
  }
  function importCustomArgs() {
    const res = importSupportedArgs(customArgsText, args, commandsSchema, true)
    if (res.imported.length === 0) return
    const newArgs = { ...res.args }
    if (res.text === '') delete newArgs[CUSTOM_ARGS_KEY]
    else newArgs[CUSTOM_ARGS_KEY] = res.text
    commit(newArgs)
  }

  // ----- handleUpdate + changed-state tracking -----
  const handleUpdate = (argName: string, value: any) => {
    const newArgs = { ...args }
    if (value === null || value === false || value === '') delete newArgs[argName]
    else newArgs[argName] = value
    commit(newArgs)
  }
  // Map each sampling arg to its field name on a SamplingPreset's
  // `values` object, used to diff against the Sampling Preset this Template
  // was last set from, independent of whichever engine preset
  // (Quick/FullAuto/Clear) is active.
  const SAMPLING_FIELD_MAP: Record<string, string> = {
    '--temperature': 'temperature', '--top-k': 'topK', '--top-p': 'topP',
    '--min-p': 'minP', '--repeat-penalty': 'repeatPenalty', '--presence-penalty': 'presencePenalty'
  }
  // Like derivedPresetMode, the selected Sampling Preset is derived from this
  // Template's own args (the SAMPLING_PRESET_MARKER set when a preset is
  // applied or seeded), not from the star. The star only decides what NEW
  // Templates start with, and is the fallback for Templates with no marker or
  // whose preset was deleted.
  const starredSamplingPreset = samplingPresets?.find(p => p.isStarred) || samplingPresets?.[0]
  const selectedSamplingPreset = samplingPresets?.find(p => p.id === args[SAMPLING_PRESET_MARKER]) || starredSamplingPreset
  function getSamplingBaseValue(arg: string): any {
    const field = SAMPLING_FIELD_MAP[arg]
    if (!selectedSamplingPreset?.values || !field) return undefined
    return (selectedSamplingPreset.values as any)[field]
  }

  function isChanged(cmd: CommandParam, val: any): boolean {
    // The highlight is driven by whichever preset is ACTUALLY selected:
    //  - Clear: no preset is applied, so there's no baseline to diff against
    //    at all — nothing is ever highlighted as "changed".
    //  - Quick / FullAuto: both share the exact same engine baseline (see
    //    buildQuickEngineBaseline) — diff against THAT, not a stale
    //    hardcoded copy that could drift from what the button actually sets.
    // Sampling keys (temperature/top-p/etc.) are compared separately,
    // against the SELECTED sampling preset, never against the
    // engine preset (Quick/FullAuto/Clear never touch them), and this
    // comparison applies regardless of derivedPresetMode/Clear, since it's
    // an independent axis from the engine baseline.
    if (SAMPLING_KEYS.includes(cmd.arg)) {
      const target = getSamplingBaseValue(cmd.arg)
      if (target === undefined) return false
      const currentSet = val !== undefined && val !== false && val !== ''
      if (!currentSet) return false
      return String(val) !== String(target)
    }
    if (derivedPresetMode === 'clear') return false
    // --gpu-layers isn't a static baseline value — Quick/FullAuto set it
    // dynamically based on Dense-vs-MoE (see the identical isMoe branch in
    // handleQuickPreset/handleFullAutoPreset): MoE leaves it unset ("auto"),
    // Dense sets it to gpuLayersMax (request all layers, not a computed VRAM
    // recommendation). Handle it explicitly, mirroring the actual preset logic.
    if (cmd.arg === '--gpu-layers') {
      const expectedUnset = isMoe || !blockCount || blockCount <= 0
      const currentUnset = val === undefined || val === '' || val === false
      if (expectedUnset) return !currentUnset
      return currentUnset || String(val) !== String(gpuLayersMax)
    }
    const quickBaselines: Record<string, any> = buildQuickEngineBaseline({ cpuInfo, backendKey: effectiveBackend?.backendKey, backendInfo: effectiveBackend, cpuThreadsOverridePercent })
    // Ctx-size baseline = Overrides > Default Context, capped at the model's own (nothing when it is 0).
    if (meta?.contextLength && meta.contextLength > 0 && quickDefaultContext > 0) {
      quickBaselines['--ctx-size'] = quickDefaultContext
    }
    const baseline = quickBaselines[cmd.arg]
    if (baseline !== undefined) {
      const currentSet = val !== undefined && val !== false && val !== ''
      const baseSet = baseline !== undefined && baseline !== false && baseline !== ''
      if (!currentSet && !baseSet) return false
      if (currentSet !== baseSet) return true
      return String(val) !== String(baseline)
    }
    const def = cmd.default
    const currentSet = val !== undefined && val !== false && val !== ''
    const defSet = def !== undefined && def !== false && def !== '' && def !== -1
    if (!currentSet && !defSet) return false
    if (currentSet !== defSet) return true
    return String(val) !== String(def)
  }
  function handleReset(cmd: CommandParam) {
    const newArgs: Record<string, any> = { ...args }
    // CPU Threads resets to the recommended count (not the schema default of -1).
    if (cmd.arg === '--threads') {
      newArgs[cmd.arg] = recommendedThreads
      commit(newArgs)
      return
    }
    // Sampling keys reset to the selected sampling preset's value,
    // independent of the engine preset (Quick/FullAuto/Clear).
    if (SAMPLING_KEYS.includes(cmd.arg)) {
      const target = getSamplingBaseValue(cmd.arg)
      if (target !== undefined) {
        newArgs[cmd.arg] = target
        commit(newArgs)
        return
      }
    }
    // Mirror the same explicit --gpu-layers handling as
    // isChanged() above — reset to "unset/auto" for MoE, or gpuLayersMax
    // (all layers, not a computed VRAM recommendation) for Dense.
    if (cmd.arg === '--gpu-layers' && derivedPresetMode !== 'clear') {
      if (isMoe || !blockCount || blockCount <= 0) {
        delete newArgs[cmd.arg]
      } else {
        newArgs[cmd.arg] = gpuLayersMax
      }
      commit(newArgs)
      return
    }
    // Reset to the current preset baseline, not the schema default.
    // Same unification as isChanged() above.
    if (derivedPresetMode !== 'clear' && !SAMPLING_KEYS.includes(cmd.arg)) {
      const quickBaselines: Record<string, any> = buildQuickEngineBaseline({ cpuInfo, backendKey: effectiveBackend?.backendKey, backendInfo: effectiveBackend, cpuThreadsOverridePercent })
      // The same Ctx-size baseline isChanged() diffs against; 0 means the flag is left to llama.cpp.
      if (cmd.arg === '--ctx-size' && meta?.contextLength && meta.contextLength > 0) {
        if (quickDefaultContext === 0) {
          delete newArgs[cmd.arg]
          commit(newArgs)
          return
        }
        quickBaselines['--ctx-size'] = quickDefaultContext
      }
      const baseline = quickBaselines[cmd.arg]
      if (baseline !== undefined) {
        newArgs[cmd.arg] = baseline
        commit(newArgs)
        return
      }
    }
    // Clear preset: reset to empty (no value = auto/implicit default)
    const def = cmd.default
    if (def === undefined || def === false || def === '' || def === -1) delete newArgs[cmd.arg]
    else newArgs[cmd.arg] = def
    commit(newArgs)
  }

  // ----- Quick / Clear presets -----
  const cardPlatform = () => /win/i.test(navigator.platform) ? 'win32' : /mac/i.test(navigator.platform) ? 'darwin' : 'linux'
  // The presets are the card's (FULL AUTO extends Quick; Manual clears). What only the app knows is
  // supplied as the functions the card's expressions call, from the same helpers the new-Template
  // baseline uses.
  function applyCardPreset(id: string): Record<string, any> {
    const presets = cardLayout?.presets ?? []
    const preset = presets.find(p => p.id === id)
    if (!preset || !commandsSchema) return args
    const ctx: CardContext = {
      ...emptyCardContext(cardPlatform()),
      args,
      system: buildSystemContext(cardPlatform(), reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB), vramInfo as any, cpuInfo),
      model: buildModelContext(effectiveModelPath, meta),
      overrides: { ...emptyCardContext(cardPlatform()).overrides, defaultContext: quickDefaultContext },
      app: {
        recommendedThreads: () => computeRecommendedThreads(cpuInfo, cpuThreadsOverridePercent),
        kvQuantK: () => defaultKvQuantFor(effectiveBackend?.backendKey),
        kvQuantV: () => defaultKvQuantVFor(effectiveBackend?.backendKey),
        vramOverheadMB: () => defaultVramOverheadForBackend(detectBackendRuntimeType(effectiveBackend)),
        ramOverheadMB: () => DEFAULT_RAM_OVERHEAD_MB,
        // A MoE model gets a memory-aware context (what is left after the weights), capped at the model's own.
        fitContext: cap => {
          const limit = typeof cap === 'number' ? cap : 32768
          if (!isMoe || !vramBudget || !(meta?.contextLength > 0)) return null
          return estimateMoeDefaultContext({
            meta, modelSizeMB, kvQuantType: kvQuantK, kvQuantTypeV: kvQuantV,
            freeVRAMMB: vramBudget.freeVRAMMB, freeRAMMB: vramBudget.freeRAMMB,
            vramOverheadMB: vramBudget.overheadMB, ramOverheadMB: vramBudget.ramOverheadMB,
            mmprojSizeMB: mmprojEnabled ? mmprojSizeMB : 0,
            fallback: Math.min(meta.contextLength, limit), cap: meta.contextLength
          })
        }
      }
    }
    return applyPresetTo(commandsSchema.categories, presets, preset, args, ctx)
  }
  // Quick/FullAuto/Manual never touch sampling values: those are set once at template creation from the
  // starred sampling preset and then only edited directly (the card's Manual keeps them).
  function handleQuickPreset() {
    // Presets reset to the baseline, which includes the draft KV types.
    commit(applySpecDraftKvDefaults(applyCardPreset('quick'), effectiveBackend?.backendKey, { force: true }))
    // Mark Quick as the active baseline so blue lines DON'T appear.
    setPresetMode('quick')
  }
  function handleClearPreset() {
    commit(applyCardPreset('clear'))
    setPresetMode('clear')
  }
  // FULL AUTO = Quick + Ignore-Context-Override ON + Auto-Context-Fill ON (llama-server --fit handles
  // offloading and the context).
  function handleFullAutoPreset() {
    commit(applySpecDraftKvDefaults(applyCardPreset('fullauto'), effectiveBackend?.backendKey, { force: true }))
    setPresetMode('fullauto')
  }

  // ----- Command preview -----
  // The preview must show what ACTUALLY reaches llama-server, not just the
  // raw stored args:
  //  1. The global "Minimum Context Length Override" floor — when enabled and
  //     not ignored, ModelCard.tsx's actual launch logic uses
  //     max(preset --ctx-size, override) as the real --ctx-size, so the
  //     preview computes the same floor rather than showing the raw preset value.
  //  2. The "this differs from the stored value" case is made visually
  //     obvious, so the user can tell at a glance when something here isn't
  //     literally what's saved in the template.
  // effectiveCtx below duplicates ModelCard.tsx's calculation exactly (same
  // fallback chain, same floor behavior) so the preview and the actual
  // launch can never disagree.
  const previewEffectiveCtx = useMemo(() => {
    const presetCtx = args['--ctx-size']
    const presetVal = presetCtx !== undefined && presetCtx !== '' && presetCtx !== null ? Number(presetCtx) : 0
    const native = contextLength > 0 ? contextLength : 0
    let base = presetVal > 0 ? presetVal : (native > 0 ? native : 32768)
    if (!ignoreCtxOverride && autoCtxFill === 'off' && modelDefaults?.autoFitEnabled) {
      const minCtx = Math.max(2048, Number(modelDefaults.autoFitContextLength) || 32768)
      base = Math.max(base, minCtx)
    }
    return base
  }, [args, contextLength, ignoreCtxOverride, autoCtxFill, modelDefaults])
  const ctxOverriddenInPreview = (() => {
    if (ignoreCtxOverride || autoCtxFill !== 'off' || !modelDefaults?.autoFitEnabled) return false
    const rawCtx = args['--ctx-size'] !== undefined && args['--ctx-size'] !== '' && args['--ctx-size'] !== null ? Number(args['--ctx-size']) : 0
    return previewEffectiveCtx > rawCtx
  })()

  // Every global override (Minimum Context Length, Parallel Inference, Base
  // URL Override's port/local-network/API-key) is reflected here too, not
  // just whatever is literally stored in the template's own args — these
  // mirror ModelCard.tsx's own override logic exactly so the preview and the
  // real launch can never disagree.
  //
  // Parallel Inference override (Overrides → Parallel Inference).
  const parallelOverrideActive = !!modelDefaults?.parallelOverrideEnabled
  const previewEffectiveParallel = parallelOverrideActive
    ? (modelDefaults.parallelInferenceMode === 'separate'
        ? Math.max(1, Number(isMoe ? modelDefaults.parallelOverrideValueMoe : modelDefaults.parallelOverrideValueDense) || 4)
        : Math.max(1, Number(modelDefaults.parallelOverrideValue) || 4))
    : null  // null = don't touch, use whatever's in the template's own args
  const parallelOverriddenInPreview = parallelOverrideActive

  // Base URL Override (Overrides → Base URL Override): port always wins when
  // enabled (main process force-rewrites --port to the resolved port
  // regardless of what's in the template's args — see run-model's "ALWAYS
  // update the --port argument" comment); host/api-key only apply when their
  // own sub-toggle is also on.
  const serverOverrides = activeServerOverrides(baseUrlOverride, ignoreBaseUrlOverride)
  const templatePort = card?.template.serverPort || serverPortFallback || 8080
  const previewEffectivePort = serverOverrides.port ?? templatePort
  const portOverriddenInPreview = serverOverrides.port !== null
  const hostOverrideActive = serverOverrides.host !== null
  const apiKeyOverrideActive = serverOverrides.apiKey !== null

  // Shared by all three preview builders below: takes the raw args, strips
  // out whatever's being override-controlled, and injects the effective
  // (possibly overridden) value in its place — the same transform, reused
  // three times instead of drifting apart again.
  function buildRuntimeArgs(): Record<string, any> {
    const isAutoFitAuto = autoCtxFill === 'auto'
    const runtimeArgs: Record<string, any> = {}
    for (const [k, v] of Object.entries(args)) {
      if (k.startsWith('__')) continue  // internal UI flags never reach llama-server
      if (k === '--ctx-size' || k === '-c') continue  // handled via previewEffectiveCtx
      if (k === '--parallel' || k === '-np') continue  // handled via previewEffectiveParallel
      if (k === '--port') continue  // handled via previewEffectivePort
      if (k === '--host' && hostOverrideActive) continue  // overridden below
      if (k === '--api-key' && apiKeyOverrideActive) continue  // overridden below
      if (k === '--fit' || k === '-fit') {
        if (isAutoFitAuto) { runtimeArgs[k] = 'on'; continue }
      }
      runtimeArgs[k] = v
    }
    if (isAutoFitAuto && runtimeArgs['--fit'] === undefined && runtimeArgs['-fit'] === undefined) {
      runtimeArgs['--fit'] = 'on'
    }
    if (!isAutoFitAuto) runtimeArgs['--ctx-size'] = previewEffectiveCtx
    runtimeArgs['--parallel'] = previewEffectiveParallel !== null ? previewEffectiveParallel : (args['--parallel'] ?? args['-np'])
    if (runtimeArgs['--parallel'] === undefined || runtimeArgs['--parallel'] === null) delete runtimeArgs['--parallel']
    runtimeArgs['--port'] = previewEffectivePort
    if (serverOverrides.host !== null) runtimeArgs['--host'] = serverOverrides.host
    if (serverOverrides.apiKey !== null) runtimeArgs['--api-key'] = serverOverrides.apiKey
    // The server answers to the Template's name (the main process adds --alias at launch).
    if (!runtimeArgs['--alias'] && !runtimeArgs['-a'] && card?.template.name) runtimeArgs['--alias'] = card.template.name
    // Same rule as the real launch (ModelCard.tsx / mcpControl.ts): only with
    // a projector in use, and never --mmproj-offload (GPU offload is the default).
    if ((runtimeArgs['--mmproj'] || runtimeArgs['-mm']) && mmprojOffloadToRam) { runtimeArgs['--no-mmproj-offload'] = true; delete runtimeArgs['--mmproj-device'] }
    return runtimeArgs
  }

  // The command shown in the Preview, as tokens for the shared CommandPreview.
  // Built from the runtime-accurate args (see buildRuntimeArgs), so it
  // reflects every active override (context floor, parallel, port, host, API
  // key) and matches what actually reaches llama-server, not just what is
  // literally stored in this template.
  const previewTokens = useMemo<PreviewToken[]>(() => {
    const tokens: PreviewToken[] = []
    const finalModelPath = card?.template.modelPath || modelPathFallback
    if (finalModelPath) tokens.push({ flag: '-m', value: `"${finalModelPath}"` })
    Object.entries(buildRuntimeArgs()).forEach(([key, val]) => {
      if (val === false || val === null || val === '') return
      const isOverridden =
        (key === '--ctx-size' && ctxOverriddenInPreview) ||
        (key === '--parallel' && parallelOverriddenInPreview) ||
        (key === '--port' && portOverriddenInPreview) ||
        (key === '--host' && hostOverrideActive) ||
        (key === '--api-key' && apiKeyOverrideActive)
      const title = key === '--ctx-size' && isOverridden
        ? `Raised from this preset's own ${formatWithSpaces(Number(args['--ctx-size']) || 0)} by the global Minimum AutoFit override`
        : key === '--parallel' && isOverridden
          ? `Set by the global Parallel Inference override (was ${args['--parallel'] ?? args['-np'] ?? 'unset'} in this preset)`
          : key === '--port' && isOverridden
            ? `Set by the global Base URL Override (was ${templatePort} for this preset)`
            : key === '--host' && isOverridden
              ? 'Added by the global Base URL Override -> "Serve on local network"'
              : key === '--api-key' && isOverridden
                ? 'Added by the global Base URL Override -> API Key'
                : undefined
      tokens.push({ flag: key, value: val === true ? undefined : (val as string | number), overridden: isOverridden, title })
    })
    for (const e of parseCustomArgs(customArgsText)) {
      if (e.flag === '-m' || e.flag === '--model' || e.flag === '--port') continue
      tokens.push({ flag: e.flag, value: e.values.length ? e.values.join(' ') : undefined, title: 'From Custom Arguments' })
    }
    return tokens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args, ignoreCtxOverride, ignoreBaseUrlOverride, autoCtxFill, cards, templateId, modelPathFallback, serverPortFallback, previewEffectiveCtx, ctxOverriddenInPreview, previewEffectiveParallel, parallelOverriddenInPreview, previewEffectivePort, portOverriddenInPreview, hostOverrideActive, apiKeyOverrideActive, baseUrlOverride, isMoe, modelDefaults])

  // While a layout is edited every group, block and row stays in the list so it can be placed.
  const listQuery = layoutEditing ? '' : searchQuery
  // How the list is laid out comes from the card of the engine (sections, rows left to widgets, blocks,
  // header widgets); the Common view from the parameters the card marks `common`.
  const cardLayout = commandsSchema?.layout
  const COMMON_VISIBLE = useMemo(() => new Set((commandsSchema?.categories ?? []).flatMap(c => c.commands.filter(x => x.common).map(x => x.arg))), [commandsSchema])
  const paramSections = useMemo(
    () => commandsSchema ? buildParamSections(commandsSchema.categories, { query: listQuery, full: layoutEditing || paramViewMode === 'full', common: COMMON_VISIBLE, sections: cardLayout?.sections, hidden: cardLayout?.hidden }) : [],
    [commandsSchema, cardLayout, COMMON_VISIBLE, listQuery, paramViewMode, layoutEditing]
  )


  // ----- Render a single command row -----

  return {
    cards,
    cpuInfo,
    paramViewMode,
    setParamViewMode,
    modelDefaults,
    vramInfo,
    systemRam,
    searchQuery,
    setSearchQuery,
    showMemoryEngineControl,
    setShowMemoryEngineControl,
    isRunning,
    disabled,
    effectiveBackend,
    commandsSchema,
    argsRef,
    effectiveModelPath,
    meta,
    isMoe,
    recommendedThreads,
    derivedPresetMode,
    perLayerEmbdMB,
    autoCtxFill,
    vramOverheadEnabled,
    vramOverheadDefault,
    vramOverheadIsSet,
    vramOverheadMB,
    ramOverheadEnabled,
    ramOverheadIsSet,
    ramOverheadMB,
    vramBudget,
    maxFitResult,
    devBackend,
    commit,
    customArgsText,
    setCustomArgsText,
    importCustomArgs,
    handleUpdate,
    isChanged,
    handleReset,
    cardPlatform,
    handleQuickPreset,
    handleClearPreset,
    handleFullAutoPreset,
    parallelOverrideActive,
    previewEffectiveParallel,
    serverOverrides,
    templatePort,
    previewTokens,
    listQuery,
    cardLayout,
    COMMON_VISIBLE,
    paramSections,
    templateId,
    args,
    onServerPortChange,
    headerPortalTarget,
    layoutEditing
  }
}
