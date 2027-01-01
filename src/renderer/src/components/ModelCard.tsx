import React, { useEffect, useMemo } from 'react'
import { useStore } from '../store/useStore'
import { Play, Square, Settings, ChevronDown, Globe, AlertCircle, Gauge, Loader2, Star } from 'lucide-react'
import type { CardState, CheckpointMode } from '../../../shared/types'
import { applyMmprojOffloadFlag, applyStrataVisionDefault } from '../../../shared/mmprojOffload'
import { modelEntryHasPath } from '../../../shared/ggufShards'
import { findSameNamedModels } from '../../../shared/modelReconnect'
import CmdParamsEditor from './CmdParamsEditor'
import EngineParamsEditor from './EngineParamsEditor'
import CardParamsEditor from './CardParamsEditor'
import LayoutToolbar from './LayoutToolbar'
import { engineDef, engineOf, ENGINE_CHAT_UI_KEY } from '../../../shared/engines'
import { buildStrataArgv, strataInfoFor, strataLaunchSource } from '../../../shared/strata'
import { resolveEngineBackend, resolveLlamaTarget } from '../utils/engineBackends'
import { effectiveTemplatePort, starColorForPort } from '../utils/templatePort'
import { CUSTOM_ARGS_KEY, customArgsLaunchTokens } from '../../../shared/customArgs'
interface Props {
  card: CardState
  selected?: boolean
  // Waiting to be moved by a pending Cut.
  cut?: boolean
}
export default function ModelCard({ card, selected, cut }: Props) {
  const { toggleCardExpanded, setCardStatus, backends, activeBackend, commandsSchema, models, modelDefaults, ggufMetadata, cards, baseUrlOverride, layoutEdit, cancelLayoutEdit } = useStore()

  // Compute the EFFECTIVE context that will be passed to
  // llama.cpp on the next run. Precedence:
  //   1. Per-preset "Ignore Minimum Auto Fit Context length Override" (__ignoreCtxOverride) ON
  //      → use the preset's own --ctx-size (or AutoFill-computed value), ignoring
  //      the global Minimum AutoFit override from Settings.
  //   2. Global "Minimum Context Length Override" (Model Defaults → autoFitEnabled)
  //      ON → acts as a MINIMUM (floor): use max(preset --ctx-size, override).
  //      If the preset's ctx is higher, it's respected. If lower, the minimum wins.
  //   3. OFF → use the preset's own --ctx-size value (if set and > 0).
  //   4. Otherwise fall back to the model's native context_length from the
  //      GGUF metadata, then 32768.
  const cardEngine = engineOf(card.template)
  const ignoreCtxOverride = card.template.args?.['__ignoreCtxOverride'] === true
  const autoCtxFill = (card.template.args?.['__autoCtxFill'] as 'off' | 'auto') || 'off'
  const effectiveCtx = useMemo(() => {
    // Other engines carry their own context flag, and 0 means the engine
    // picks (no badge). None of the llama.cpp overrides below apply.
    if (cardEngine !== 'llama.cpp') {
      const own = Number(card.template.args?.['--context'])
      return own > 0 ? own : 0
    }
    const presetCtx = card.template.args?.['--ctx-size']
    const presetVal = presetCtx !== undefined && presetCtx !== '' && presetCtx !== null ? Number(presetCtx) : 0
    const meta = ggufMetadata[card.template.modelPath || '']
    const native = meta?.contextLength && meta.contextLength > 0 ? meta.contextLength : 0
    // Base value: preset ctx, else native, else 32768.
    let base = presetVal > 0 ? presetVal : (native > 0 ? native : 32768)
    // Global override acts as a MINIMUM (floor), not a strict override.
    // When the override is enabled and not ignored, ensure ctx >= autoFitContextLength.
    // (Skipped under Automatic Context Fill: --fit picks the context, nothing is passed.)
    if (!ignoreCtxOverride && autoCtxFill === 'off' && modelDefaults?.autoFitEnabled) {
      // Was `Math.max(2048, ... || 32768)` — a hard 2048 floor plus a
      // `||` fallback that treats 0 as falsy. Both defeated the point of
      // allowing 0 ("no minimum, defer to the template's/model's own
      // context") — 0 would get silently promoted to 32768 by the `||`, and
      // even a genuinely-set low value could never go below 2048. Use isNaN
      // for the fallback and drop the hard floor entirely: 0 now means
      // exactly what it should, no minimum at all (Math.max(base, 0) is a
      // no-op, leaving `base` as whatever the template/model already gives).
      const overrideVal = Number(modelDefaults.autoFitContextLength)
      const minCtx = Math.max(0, isNaN(overrideVal) ? 32768 : overrideVal)
      base = Math.max(base, minCtx)
    }
    return base
  }, [modelDefaults, card.template.args, card.template.modelPath, ggufMetadata, ignoreCtxOverride, autoCtxFill, cardEngine])
  // "from override" = the value comes from the global override (blue badge).
  // When the per-preset Ignore-Override is ON, the badge is neutral (preset).
  const ctxFromOverride = cardEngine === 'llama.cpp' && !ignoreCtxOverride && autoCtxFill === 'off' && !!modelDefaults?.autoFitEnabled
  // With Automatic Context Fill on (independent of the minimum override),
  // the hint reads "*Auto Context Fill".
  const bothAutoFillOn = autoCtxFill !== 'off'

  // Overrides tab → "Parallel Inference" block. Mirrors the same
  // "global override wins" shape as the AutoFit context override above, but
  // --parallel is a hard override (not a floor) since there's no meaningful
  // "minimum parallel sequences" concept — either the override applies, or
  // the template's own value is used untouched.
  //
  // "Unified/Separate" replaces the old MoE-only scoping
  // toggle — Unified applies ONE value to both Dense and MoE; Separate lets
  // Dense and MoE have their own independent override values.
  const meta = ggufMetadata[card.template.modelPath || '']
  const isMoeModel = !!meta?.isMoe || (meta?.expertCount || 0) > 0
  const parallelOverrideActive = !!modelDefaults?.parallelOverrideEnabled
  const effectiveParallel = parallelOverrideActive
    ? (modelDefaults.parallelInferenceMode === 'separate'
        ? Math.max(1, Number(isMoeModel ? modelDefaults.parallelOverrideValueMoe : modelDefaults.parallelOverrideValueDense) || 4)
        : Math.max(1, Number(modelDefaults.parallelOverrideValue) || 4))
    : null  // null = don't touch, use whatever's in the template's own args
  const isMainTemplate = card.template.mainForPort === true
  const myEffectivePort = effectiveTemplatePort(card.template, baseUrlOverride)
  const starColor = useMemo(() => {
    if (!isMainTemplate) return undefined
    const mainTemplates = cards.map(c => c.template).filter(t => t.mainForPort === true)
    return starColorForPort(myEffectivePort, mainTemplates, baseUrlOverride)
  }, [isMainTemplate, myEffectivePort, cards, baseUrlOverride])
  const isRunning = card.status === 'running'
  const isStopping = card.status === 'stopping'
  // Started, but the server is not answering yet.
  const isLoading = isRunning && !card.ready
  const isExpanded = card.expanded
  const layoutEditing = layoutEdit?.templateId === card.template.id
  // The layout controls dock to the open list, so editing ends when the list closes.
  useEffect(() => { if (layoutEditing && !isExpanded) cancelLayoutEdit() }, [layoutEditing, isExpanded, cancelLayoutEdit])
  const templateModelPath = card.template.modelPath
  const modelExists = !templateModelPath || models.some(g => g.models.some(m => modelEntryHasPath(m, templateModelPath)))
  // Several detected models with the missing file's name: none is picked for it.
  const nameConflict = !modelExists && templateModelPath ? findSameNamedModels(templateModelPath, models) : []
  async function handleRunToggle() {
    if (isRunning) {
      // Enter 'stopping' state: disables the Start button + shows a spinner while
      // the main process kills the tree and waits for the port to be released.
      // This is what makes rapid Stop→Start reliable (no more "port in use").
      setCardStatus(card.template.id, 'stopping')
      const res = await window.api.stopModel(card.template.id)
      if (res.success) setCardStatus(card.template.id, 'idle')
      else { setCardStatus(card.template.id, 'running'); alert(`Failed to stop: ${res.error}`) }
      return
    }
    if (cardEngine !== 'llama.cpp') {
      if (engineDef(cardEngine).missing) {
        alert(`The engine card "${cardEngine}" is not loaded. Add it in Settings > Engines > Engine Cards, or edit the Template to pick another engine.`)
        return
      }
      const build = resolveEngineBackend(cardEngine, { backendKey: card.template.backendKey }, backends, activeBackend, useStore.getState().engineGlobals)
      if (!build || !build.exe) {
        alert(`${engineDef(cardEngine).label} is not installed. Install it from Settings > Engine Tracker.`)
        return
      }
      const modelPath = card.template.modelPath
      if (!modelPath) { alert('This Template has no model file selected.'); return }
      if (engineDef(cardEngine).card) {
        const cardRes = await window.api.runModel({
          id: card.template.id,
          name: card.template.name,
          backendPath: build.path,
          exe: build.exe,
          args: [],
          openBrowser: useStore.getState().modelDefaults?.autoOpenChatUI === true,
          port: card.template.serverPort || 8080,
          ignoreBaseUrlOverride: card.template.args?.['__ignoreBaseUrlOverride'] === true,
          engine: cardEngine,
          modelPath,
          cardArgs: card.template.args
        })
        if (cardRes.success) setCardStatus(card.template.id, 'running', cardRes.pid, cardRes.port)
        else { alert(`Failed to run: ${cardRes.error}`); setCardStatus(card.template.id, 'error') }
        return
      }
      const meta = ggufMetadata[modelPath]
      // The Overrides page can force one parallel value on every Strata
      // Template, like the llama.cpp parallel override does for its own.
      const forcedParallel = (await window.api.getEngineSettings().catch(() => null))?.strata.parallelOverride
      const info = strataInfoFor(meta, build.backendKey)
      const built = buildStrataArgv({
        ...strataLaunchSource(modelPath, info, card.template.args), family: info?.family, model: info?.model,
        port: card.template.serverPort || 8080,
        args: forcedParallel ? { ...card.template.args, '--parallel': forcedParallel } : card.template.args
      })
      if ('error' in built) { alert(built.error); return }
      const engineRes = await window.api.runModel({
        id: card.template.id,
        name: card.template.name,
        backendPath: build.path,
        exe: build.exe,
        args: built.argv,
        openBrowser: useStore.getState().modelDefaults?.autoOpenChatUI === true,
        port: card.template.serverPort || 8080,
        ignoreBaseUrlOverride: card.template.args?.['__ignoreBaseUrlOverride'] === true,
        engine: cardEngine,
        modelPath,
        checkpointMode: (card.template.args?.['__checkpointMode'] as CheckpointMode) || 'follow'
      })
      if (engineRes.success) setCardStatus(card.template.id, 'running', engineRes.pid, engineRes.port)
      else { alert(`Failed to run: ${engineRes.error}`); setCardStatus(card.template.id, 'error') }
      return
    }
    // The Template's pin decides the engine: its repo and backend type, and the
    // version of them when that is still installed (a version folder is replaced
    // by an update or rebuild). A pin that cannot be met is reported instead of
    // being started on the sidebar's global backend, which is another engine.
    const resolved = resolveLlamaTarget(
      { backendKey: card.template.backendKey, backendType: card.template.backendType, backendVersion: card.template.backendVersion },
      backends, activeBackend, useStore.getState().engineGlobals
    )
    if (resolved.missing) {
      alert(`The backend pinned in this Template is not available: ${resolved.missing}. It was not started on a different backend. Install it from Settings > Engine Tracker, or edit the Template to pick another backend or follow the global one.`)
      return
    }
    const targetBackend = resolved.build
    if (!targetBackend || !targetBackend.exe) {
      alert('Backend not found or has no executable.')
      return
    }
    // The schema used to decide which args are "known" (and thus how they're
    // serialized, e.g. bare boolean flags) must come from the backend that is
    // actually about to run, not whatever backend is active in the sidebar --
    // otherwise a template pinned to one fork gets launched using another
    // fork's command shape.
    const runSchema = targetBackend.backendKey === activeBackend?.backendKey
      ? commandsSchema
      : await window.api.getCommands(targetBackend.backendKey)
    const args: string[] = []
    const tArgs = card.template.args
    if (card.template.modelPath) args.push('-m', card.template.modelPath)
    // Helper to check if a key is an internal UI flag (not a real CLI arg).
    const isInternal = (k: string) => k.startsWith('__')
    if (runSchema) {
      const knownArgs = new Set<string>()
      for (const cat of runSchema.categories) {
        for (const cmd of cat.commands) {
          knownArgs.add(cmd.arg)
          const val = tArgs[cmd.arg]
          if (val !== undefined && val !== null && val !== '') {
            if (cmd.type === 'boolean') { if (val === true) args.push(cmd.arg) }
            else if (Array.isArray(val)) { for (const item of val) if (String(item).trim() !== '') args.push(cmd.arg, String(item)) }
            else args.push(cmd.arg, String(val))
          }
        }
      }
      // Safety net: a key can exist in a template's saved `args` without (yet)
      // existing in the loaded schema — e.g. a per-backend commands.json that
      // predates a newly-added flag, before the healing migration in
      // get-commands has had a chance to run. Rather than silently dropping
      // it from the actual launch command (which is how --kv-unified went
      // missing from real runs while still showing correctly in the command
      // preview, which is built straight from `args` rather than the schema),
      // fall back to passing any unrecognized, non-internal key straight
      // through.
      for (const [k, v] of Object.entries(tArgs)) {
        if (isInternal(k) || knownArgs.has(k)) continue
        if (v === true) args.push(k)
        else if (Array.isArray(v)) { for (const item of v) if (String(item).trim() !== '') args.push(k, String(item)) }
        else if (v !== false && v !== null && v !== '') args.push(k, String(v))
      }
    } else {
      for (const [k, v] of Object.entries(tArgs)) {
        if (isInternal(k)) continue  // skip __-prefixed internal flags
        if (v === true) args.push(k)
        else if (Array.isArray(v)) { for (const item of v) if (String(item).trim() !== '') args.push(k, String(item)) }
        else if (v !== false && v !== null && v !== '') args.push(k, String(v))
      }
    }
    args.push(...customArgsLaunchTokens(tArgs[CUSTOM_ARGS_KEY]))
    // "Offload mmproj to RAM": the Template's own pin or the global Overrides
    // switch decides whether --no-mmproj-offload is passed. GPU offload is
    // llama-server's default, so "off" adds nothing.
    applyMmprojOffloadFlag(args, tArgs, useStore.getState().modelDefaults?.mmprojOffloadToRam)
    applyStrataVisionDefault(card.template.engine, args, useStore.getState().modelDefaults?.mmprojOffloadToRam)
    if (!args.includes('--port') && card.template.serverPort) {
      args.push('--port', String(card.template.serverPort))
    }
    // Determine how --ctx-size / --fit are passed.
    // AutoFill "Auto" (dense OR MoE): defer to llama-server's --fit — do NOT
    //   pass --ctx-size at all, so llama-server decides context freely and
    //   fits as much of it as possible.
    //   Note: --fit is a SELECT arg (options on/off), so it must be passed as
    //   "--fit on" (a bare "--fit" flag crashes llama-server → server closes
    //   instantly).
    // Otherwise: force --ctx-size to the effective context.
    const autoFitMode = autoCtxFill  // 'off' | 'auto'
    const isAutoFitAuto = autoFitMode === 'auto'
    const setCtxArg = (val: number) => {
      const idx = args.indexOf('--ctx-size')
      if (idx !== -1 && idx + 1 < args.length) { args[idx + 1] = String(val); return }
      const shortIdx = args.indexOf('-c')
      if (shortIdx !== -1 && shortIdx + 1 < args.length) { args[shortIdx + 1] = String(val); return }
      args.push('--ctx-size', String(val))
    }
    const removeCtxArg = () => {
      let idx = args.indexOf('--ctx-size')
      while (idx !== -1) { args.splice(idx, idx + 1 < args.length ? 2 : 1); idx = args.indexOf('--ctx-size') }
      let sIdx = args.indexOf('-c')
      while (sIdx !== -1) { args.splice(sIdx, sIdx + 1 < args.length ? 2 : 1); sIdx = args.indexOf('-c') }
    }
    const setFitArg = (val: string) => {
      const idx = args.indexOf('--fit')
      if (idx !== -1 && idx + 1 < args.length) { args[idx + 1] = val; return }
      const shortIdx = args.indexOf('-fit')
      if (shortIdx !== -1 && shortIdx + 1 < args.length) { args[shortIdx + 1] = val; return }
      args.push('--fit', val)
    }
    if (isAutoFitAuto) {
      // Auto: defer to llama-server --fit (handles offloading + context).
      removeCtxArg()
      setFitArg('on')
    } else {
      setCtxArg(effectiveCtx)
    }
    // Parallel Inference override — hard-overrides --parallel (not a
    // floor like the context override; there's no "minimum parallel
    // sequences" that makes sense), scoped to MoE-only unless that scoping
    // is turned off in Overrides.
    if (effectiveParallel !== null) {
      const idx = args.indexOf('--parallel')
      if (idx !== -1 && idx + 1 < args.length) args[idx + 1] = String(effectiveParallel)
      else {
        const shortIdx = args.indexOf('-np')
        if (shortIdx !== -1 && shortIdx + 1 < args.length) args[shortIdx + 1] = String(effectiveParallel)
        else args.push('--parallel', String(effectiveParallel))
      }
    }
    // The bundled webui is always available now (Chat UI/API Only per-
    // Template switch was removed) — "Open Chat" is always offered once
    // running, so --no-webui is never passed.
    const openBrowser = useStore.getState().modelDefaults?.autoOpenChatUI === true
    const res = await window.api.runModel({
      id: card.template.id,
      name: card.template.name,
      backendPath: targetBackend.path,
      exe: targetBackend.exe,
      args,
      openBrowser,
      port: card.template.serverPort || 8080,
      ignoreBaseUrlOverride: card.template.args?.['__ignoreBaseUrlOverride'] === true,
      checkpointMode: (card.template.args?.['__checkpointMode'] as CheckpointMode) || 'follow'
    })
    if (res.success) setCardStatus(card.template.id, 'running', res.pid, res.port)
    else { alert(`Failed to run: ${res.error}`); setCardStatus(card.template.id, 'error') }
  }
  return (
    <div className={`model-card ${isRunning ? 'running' : ''} ${isLoading ? 'starting' : ''} ${selected ? 'selected' : ''} ${cut ? 'card-cut' : ''}`} style={{ overflow: 'visible' }}>
      <div className="card-drag-region">
        <div className="card-header">
          <div className="card-icon">
            {isRunning ? (
              <div className="spin"><Settings size={20} className={isLoading ? 'text-warning' : 'text-success'} /></div>
            ) : isStopping ? (
              <div className="spin"><Settings size={20} className="text-warning" /></div>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                <line x1="12" y1="22.08" x2="12" y2="12" />
              </svg>
            )}
          </div>
          <div className="card-info">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <h3 className="card-name" title={card.template.name}>{card.template.name}</h3>
              {isMainTemplate && (
                <span title={`Main Template for port ${myEffectivePort}`} style={{ display: 'inline-flex', flexShrink: 0 }}>
                  <Star size={14} style={{ fill: starColor, color: starColor }} />
                </span>
              )}
              {/* Feature (context): badge showing the context amount that will be
                  (or is being) used by llama.cpp. When the Minimum Context Length
                  Override is ON (and the per-preset "Ignore" is OFF), the badge is
                  blue and matches the Model Defaults value; otherwise it reflects
                  the preset's --ctx-size. Always visible so the user can verify
                  the value before/while running. */}
              {(cardEngine === 'llama.cpp' || effectiveCtx > 0) && <span
                className={`ctx-badge ${ctxFromOverride ? 'ctx-badge-override' : ''} ${isRunning ? 'ctx-badge-live' : ''}`}
                title={
                  ctxFromOverride
                    ? `Context: ${effectiveCtx.toLocaleString()} tokens — from Minimum Context Length Override (Model Defaults). Passed to llama.cpp, /props and the chat window.`
                    : cardEngine === 'llama.cpp'
                      ? `Context: ${effectiveCtx.toLocaleString()} tokens - from this preset's --ctx-size. Passed to llama.cpp, /props and the chat window.`
                      : `Context: ${effectiveCtx.toLocaleString()} tokens - from this Template's --context. Passed to ${engineDef(cardEngine).label} and the chat window.`
                }
              >
                <Gauge size={11} />
                ctx {effectiveCtx.toLocaleString()}
              </span>}
              {/* Yellow hint: "Auto Context Fill" when Automatic Context Fill is on,
                  else "Override is ignored" when the minimum override is ignored. */}
              {cardEngine !== 'llama.cpp' ? null : bothAutoFillOn ? (
                <span
                  className="ctx-override-hint"
                  title="Automatic Context Fill is on: llama-server --fit picks the context"
                >
                  *Auto Context Fill
                </span>
              ) : ignoreCtxOverride ? (
                <span
                  className="ctx-override-hint"
                  title="Ignore Minimum Auto Fit Context length Override is turned on in preset settings"
                >
                  *Override is ignored
                </span>
              ) : null}
            </div>
            <p className="card-desc" title={card.template.description}>{card.template.description || 'No description'}</p>
          </div>
        </div>
        <div className="card-meta">
          <span className="card-tag" title={card.template.modelPath}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" /><polyline points="14 2 14 8 20 8" /></svg>
            {!modelExists ? <span style={{ color: 'var(--danger)' }}>Missing File</span> : (card.template.modelPath?.split(/[/\\]/).pop() || 'No model')}
          </span>
          <span className="card-tag">
            <span className={`status-dot ${isLoading ? 'stopping' : isRunning ? 'running' : isStopping ? 'stopping' : 'idle'}`} />
            {isLoading ? `Loading model on port ${card.tempPort || card.template.serverPort || 8080}` : isRunning ? `Port ${card.tempPort || card.template.serverPort || 8080}${(useStore.getState().baseUrlOverride?.enabled && card.template.args?.['__ignoreBaseUrlOverride'] !== true) ? ' (Overridden)' : ''}` : isStopping ? 'Stopping…' : 'Ready'}
          </span>
          {card.template.tags?.map(t => (
            <span key={t} className="card-tag" style={{ background: 'var(--surface-2, rgba(255,255,255,0.05))', border: '1px solid var(--border)' }}>
              #{t}
            </span>
          ))}
        </div>
        {!modelExists && card.template.modelPath && (
          <div className="hub-error" style={{ margin: '0 18px 12px', fontSize: 12 }}>
            <AlertCircle size={14} />
            {nameConflict.length > 1 ? (
              <span>
                Model file not found at <code style={{ background: 'transparent', wordBreak: 'break-all' }}>{card.template.modelPath}</code>, and {nameConflict.length} detected models have that file name, so none was picked. Choose one by editing the template:
                {nameConflict.map(c => (
                  <code key={c.path} style={{ display: 'block', background: 'transparent', wordBreak: 'break-all' }}>{c.path}</code>
                ))}
              </span>
            ) : (
              <span>Model file not found at <code style={{ background: 'transparent', wordBreak: 'break-all' }}>{card.template.modelPath}</code>. Move the file back, re-download it, or edit the template.</span>
            )}
          </div>
        )}
        {}
        <div className="card-actions">
          <button
            className={`btn card-run-btn ${isRunning ? 'btn-danger' : 'btn-primary'}`}
            onClick={handleRunToggle}
            disabled={isStopping || (!isRunning && !modelExists)}
            style={isRunning ? { flex: 0.5 } : {}}
            title={isStopping ? 'Stopping… waiting for the port to be released' : (!isRunning && !modelExists ? 'Cannot start: model file is missing' : '')}
          >
            {isStopping ? <><Loader2 size={14} className="spin" /> Stopping…</> : isRunning ? <><Square size={14} /> Stop</> : <><Play size={14} /> Start</>}
          </button>
          {isRunning && (
            <button
              className="btn card-run-btn"
              style={{ flex: 0.5, background: 'var(--accent)', color: 'var(--accent-fg)' }}
              onClick={() => {
                // Pass the EFFECTIVE context (override-aware) so the chat window
                // badge shows the same value llama-server is actually using.
                window.api.openChatWindow(card.tempPort || card.template.serverPort || 8080, card.template.name, effectiveCtx, {
                  id: card.template.id,
                  name: card.template.name,
                  engineChatUi: card.template.args?.[ENGINE_CHAT_UI_KEY] === true,
                  ignoreBaseUrlOverride: card.template.args?.['__ignoreBaseUrlOverride'] === true
                })
              }}
              disabled={isLoading}
              title={isLoading ? 'The model is still loading' : 'Open Chat Window'}
            >
              <Globe size={14} /> Open Chat
            </button>
          )}
          <button
            className={`card-expand-btn ${isExpanded ? 'open' : ''}`}
            onClick={() => toggleCardExpanded(card.template.id)}
            title="Configure CLI Parameters"
          >
            <ChevronDown size={16} />
          </button>
        </div>
      </div>
      {layoutEditing && isExpanded && (
        <div className="layout-toolbar-dock">
          <LayoutToolbar />
        </div>
      )}
      <div className={`card-expanded ${isExpanded ? 'open' : ''}`}>
        <div className={`expanded-inner ${layoutEditing ? 'layout-editing-pad' : ''}`}>
          {engineOf(card.template) === 'llama.cpp'
            ? <CmdParamsEditor templateId={card.template.id} args={card.template.args} layoutEditing={layoutEditing} />
            : engineOf(card.template) === 'strata'
              ? <EngineParamsEditor engine="strata" templateId={card.template.id} args={card.template.args} layoutEditing={layoutEditing} />
              : <CardParamsEditor engine={engineOf(card.template)} templateId={card.template.id} args={card.template.args} layoutEditing={layoutEditing} />}
        </div>
      </div>
    </div>
  )
}
