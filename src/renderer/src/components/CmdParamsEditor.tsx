import { ParamControl, ParamRow, ParamSearchBox } from './paramParts'
import React from 'react'
import { createPortal } from 'react-dom'
import {
  Box, Cpu, Zap, Database, Sliders, Wind, Server, FileText, GitBranch,
  Star, Lock, Clipboard, FolderOpen,
  RotateCcw, Gauge, Layers, AlertTriangle,
  Check, ChevronDown, Repeat
} from 'lucide-react'
import type { CommandParam } from '../../../shared/types'
import HybridSlider from './HybridSlider'
import CommandPreview from './CommandPreview'
import SegmentedToggle from './SegmentedToggle'
import { formatWithSpaces } from '../utils/contextFormat'
import { paramView } from '../../../shared/cardRules'
import { PresetRoleToggle } from './CardPresetBar'
import { BLOCK_COMPONENTS } from './CardBlocks'
import type { CardBlock } from '../../../shared/cardLogic'
import { buildModelContext, buildSystemContext, emptyCardContext, type CardContext } from '../../../shared/cardContext'
import { reservedSystemRam } from '../../../shared/ramReserve'
import { findPortConflict } from '../utils/templatePort'
import SelectMenu from './SelectMenu'
import CustomArgsEditor from './CustomArgsEditor'
import LayoutSections, { type LayoutSection } from './LayoutSections'
import { DEFAULT_RAM_OVERHEAD_MB } from '../../../shared/backendOverhead'
import { useCmdEditor, type CmdEditorProps } from '../hooks/useCmdEditor'

const iconMap: Record<string, React.ReactNode> = {
  Box: <Box size={14} />, Cpu: <Cpu size={14} />, Zap: <Zap size={14} />,
  Database: <Database size={14} />, Sliders: <Sliders size={14} />, Wind: <Wind size={14} />,
  Server: <Server size={14} />, FileText: <FileText size={14} />, GitBranch: <GitBranch size={14} />,
  Star: <Star size={14} />, Repeat: <Repeat size={14} />
}

export default function CmdParamsEditor(props: CmdEditorProps) {
  const {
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
  } = useCmdEditor(props)
  if (!commandsSchema) return <div className="text-muted text-sm">No commands schema loaded. Ensure an engine is installed.</div>
  const renderCommand = (cmd: CommandParam) => {
    if (cardLayout?.hidden.includes(cmd.arg)) return null
    const val = args[cmd.arg] ?? (cmd.type === 'boolean' ? false : '')
    // changed-param (below) is relative to whichever preset is actually
    // selected, and correctly shows nothing under Clear, where there's no
    // preset baseline to diff against at all.
    const changed = isChanged(cmd, val)
    const sliderRow = cmd.widget === 'slider'
    // The global Parallel Inference override (Overrides tab) is a hard
    // override applied fresh at every launch — it never writes back
    // into the Template's own stored value above, so without this note
    // the field looks unaffected even though what actually launches
    // uses a different number entirely. A separate full-width grid row
    // (gridColumn spans both .cmd-row columns) rather than sitting
    // beside the input, right-aligned so it sits under the value
    // field without widening the input's own column.
    const parallelNote = (cmd.arg === '--parallel' || cmd.arg === '-np') && parallelOverrideActive && (
      <span
        style={{ gridColumn: '1 / -1', justifySelf: 'end', textAlign: 'right', fontSize: 10, color: 'var(--warning)' }}
        title={`The global Parallel Inference override (Overrides tab) replaces this with ${previewEffectiveParallel} at launch, regardless of the value set here.`}
      >
        overridden to {previewEffectiveParallel} at launch
      </span>
    )
    return (
      <ParamRow
        key={cmd.arg} label={cmd.label} description={cmd.description} arg={`${cmd.short ? `${cmd.short}, ` : ''}${cmd.arg}`}
        changed={changed} hybrid={sliderRow} full={cmd.type === 'text' && !cmd.widget}
        onReset={changed ? () => handleReset(cmd) : undefined} resetDisabled={disabled} resetTitle="Reset to default"
        between={parallelNote}
        after={cmd.type === 'text' && !cmd.widget ? <textarea className="cmd-textarea" value={val} placeholder={cmd.placeholder} onChange={(e) => handleUpdate(cmd.arg, e.target.value)} disabled={disabled} /> : undefined}
      >
          {/* Parameters a user added with a widget (Settings > Commands Editor) use the same controls as engine cards. */}
          {cmd.widget && (
            <ParamControl cmd={cmd} view={paramView(cmd, genericCtx)} value={args[cmd.arg]} disabled={disabled} onChange={v => handleUpdate(cmd.arg, v === null ? '' : v)} />
          )}
          {!cmd.widget && cmd.type === 'boolean' && (
            <div className="toggle-wrap">
              <label className="toggle" style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
                <input type="checkbox" checked={!!val} onChange={(e) => handleUpdate(cmd.arg, e.target.checked)} disabled={disabled} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          )}
          {!cmd.widget && cmd.type === 'number' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input type="number" className="cmd-input" value={val} placeholder={cmd.default?.toString()} min={cmd.min} max={cmd.max} step="any" onChange={(e) => handleUpdate(cmd.arg, e.target.value === '' ? '' : Number(e.target.value))} disabled={disabled} />
            </div>
          )}
          {!cmd.widget && cmd.type === 'string' && (
            <div style={{ display: 'flex', gap: 4, alignItems: 'center', width: '100%' }}>
              <input type="text" className="cmd-input" style={{ flex: 1, minWidth: 0 }} value={val} placeholder={cmd.placeholder || cmd.default?.toString()} onChange={(e) => handleUpdate(cmd.arg, e.target.value)} disabled={disabled} />
              <button type="button" className="num-btn" style={{ width: 28, height: 30, borderRadius: 'var(--radius-sm)' }} onClick={() => navigator.clipboard.readText().then(t => { if (t) handleUpdate(cmd.arg, t.replace(/(^"|"$)/g, '')) })} disabled={disabled} title="Paste from clipboard"><Clipboard size={14} /></button>
              <button type="button" className="num-btn" style={{ width: 28, height: 30, borderRadius: 'var(--radius-sm)' }} onClick={async () => { const f = await window.api?.pickAnyFile?.(); if (f) handleUpdate(cmd.arg, f) }} disabled={disabled} title="Browse file"><FolderOpen size={14} /></button>
            </div>
          )}
          {!cmd.widget && cmd.type === 'select' && (
            <SelectMenu
              variant="compact"
              style={{ width: '100%' }}
              value={String(val)}
              placeholder={cmd.emptyLabel || 'Default'}
              disabled={disabled}
              onChange={v => handleUpdate(cmd.arg, v)}
              options={[
                ...(!cmd.requireValue ? [{ value: '', label: cmd.emptyLabel || 'Default' }] : []),
                ...(cmd.options ?? []).map(opt => ({ value: opt, label: opt })),
                // A stored value outside the option list must still display as itself.
                ...(val !== '' && cmd.options && !cmd.options.includes(String(val)) ? [{ value: String(val), label: String(val) }] : [])
              ]}
            />
          )}
      </ParamRow>
    )
  }

  // ----- mmproj widget (auto-toggle + unlock manual) -----
  // ----- MoE widget -----
  // VRAM/RAM Overhead — on by default (see buildQuickEngineBaseline), split
  // into two independent pools since they're genuinely different costs:
  // VRAM overhead (GPU driver/runtime context) varies a lot by backend
  // runtime (CUDA/ROCm/Vulkan — see backendOverhead.ts), while RAM overhead
  // (mmap page-cache, tokenizer) doesn't. The VRAM control is hidden
  // entirely on a system with no VRAM at all (no discrete/integrated GPU
  // memory detected) since it has nothing to apply to. Lives in its own
  // collapsible block, separate from the Context block, since it affects
  // every memory calculation in this editor, not just context sizing.
  const renderMemoryEngineBlock = () => {
    const vramOverheadChanged = vramOverheadEnabled && vramOverheadMB !== vramOverheadDefault
    const ramOverheadChanged = ramOverheadEnabled && ramOverheadMB !== DEFAULT_RAM_OVERHEAD_MB
    return (
      <div className="collapsible-section" style={{ marginTop: 12, marginBottom: 12 }}>
        <button
          type="button"
          className="collapsible-toggle"
          onClick={() => setShowMemoryEngineControl(!showMemoryEngineControl)}
        >
          <Gauge size={14} />
          <span>Memory calculation engine control</span>
          <ChevronDown
            size={14}
            style={{ marginLeft: 'auto', transform: showMemoryEngineControl ? 'rotate(180deg)' : 'none', transition: 'transform 180ms' }}
          />
        </button>
        {showMemoryEngineControl && (
          <div className="collapsible-body">
            {(vramBudget?.totalVRAMMB || 0) > 0 && (
              <>
                <div className="mmproj-widget-row">
                  <span className="mmproj-widget-label">VRAM Overhead</span>
                  <div className="toggle-wrap">
                    <label className="toggle" style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
                      <input type="checkbox" checked={vramOverheadEnabled} onChange={(e) => {
                        const newArgs: Record<string, any> = { ...args, '__vramOverheadEnabled': e.target.checked }
                        // When turning ON for the first time, seed a backend-runtime-aware default.
                        if (e.target.checked && !vramOverheadIsSet) newArgs['__vramOverheadMB'] = vramOverheadDefault
                        commit(newArgs)
                      }} disabled={disabled} />
                      <span className="toggle-track"></span><span className="toggle-thumb"></span>
                    </label>
                  </div>
                </div>
                {vramOverheadEnabled && (
                  <div className={`cmd-row cmd-row-hybrid cmd-row-card ${vramOverheadChanged ? 'changed-param' : ''}`}>
                    {vramOverheadChanged && <div className="changed-indicator" />}
                    <div className="cmd-label-group" style={{ paddingLeft: 4 }}>
                      <div className="cmd-label">VRAM Overhead amount</div>
                      <div className="cmd-arg">GPU driver/runtime context — reduces Free VRAM only. Defaults vary by backend runtime (CUDA/ROCm/Vulkan); adjust to match your own --fit results.</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                      <HybridSlider
                        value={vramOverheadMB}
                        min={0}
                        max={vramBudget?.totalVRAMMB || 32768}
                        onChange={v => commit({ ...args, '__vramOverheadMB': v })}
                        defaultVal={vramOverheadDefault}
                        disabled={disabled}
                      />
                      {vramOverheadChanged && (
                        <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }}
                          onClick={() => commit({ ...args, '__vramOverheadMB': vramOverheadDefault })}
                          disabled={disabled}
                          title={`Reset to default (${vramOverheadDefault.toLocaleString()} MB)`}>
                          <RotateCcw size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
            <div className="mmproj-widget-row" style={{ marginTop: 8 }}>
              <span className="mmproj-widget-label">RAM Overhead</span>
              <div className="toggle-wrap">
                <label className="toggle" style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
                  <input type="checkbox" checked={ramOverheadEnabled} onChange={(e) => {
                    const newArgs: Record<string, any> = { ...args, '__ramOverheadEnabled': e.target.checked }
                    if (e.target.checked && !ramOverheadIsSet) newArgs['__ramOverheadMB'] = DEFAULT_RAM_OVERHEAD_MB
                    commit(newArgs)
                  }} disabled={disabled} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>
            {ramOverheadEnabled && (
              <div className={`cmd-row cmd-row-hybrid cmd-row-card ${ramOverheadChanged ? 'changed-param' : ''}`}>
                {ramOverheadChanged && <div className="changed-indicator" />}
                <div className="cmd-label-group" style={{ paddingLeft: 4 }}>
                  <div className="cmd-label">RAM Overhead amount</div>
                  <div className="cmd-arg">mmap page-cache pressure + tokenizer/vocab tables — reduces Free RAM only.</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                  <HybridSlider
                    value={ramOverheadMB}
                    min={0}
                    max={vramBudget?.totalRAMMB || 32768}
                    onChange={v => commit({ ...args, '__ramOverheadMB': v })}
                    defaultVal={DEFAULT_RAM_OVERHEAD_MB}
                    disabled={disabled}
                  />
                  {ramOverheadChanged && (
                    <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }}
                      onClick={() => commit({ ...args, '__ramOverheadMB': DEFAULT_RAM_OVERHEAD_MB })}
                      disabled={disabled}
                      title={`Reset to default (${DEFAULT_RAM_OVERHEAD_MB.toLocaleString()} MB)`}>
                      <RotateCcw size={12} />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  // ----- VRAM budget display -----
  // Apply the recommended GPU-layers / CPU-forced-layers value from
  // line 1 (L1) into --gpu-layers or --n-cpu-moe depending on strategy.
  function applyLine1Recommendation() {
    if (!vramBudget) return
    if (isMoe && modelDefaults.moeOffloadStrategy === 'max') {
      commit({ ...args, '--n-cpu-moe': vramBudget.recommendedLayers, '--gpu-layers': vramBudget.maxLayers })
    } else {
      commit({ ...args, '--gpu-layers': vramBudget.recommendedLayers })
    }
  }
  // Apply line 2's projection — L2 GPU layers (ideally = all layers)
  // and the context that fits alongside them.
  function applyLine2Recommendation() {
    if (!maxFitResult) return
    const newArgs: Record<string, any> = { ...args, '--ctx-size': maxFitResult.context }
    if (isMoe && modelDefaults.moeOffloadStrategy === 'max') {
      newArgs['--gpu-layers'] = maxFitResult.maxLayers
      newArgs['--n-cpu-moe'] = Math.max(0, maxFitResult.maxLayers - maxFitResult.layers)
    } else {
      newArgs['--gpu-layers'] = maxFitResult.layers
    }
    commit(newArgs)
  }

  const renderVramInfo = () => {
    if (!vramBudget) return null
    // BPW-accurate VRAM breakdown (W + KV + B + O) so the user can see
    // exactly where the memory goes and verify the calculation.
    const kv = vramBudget as any
    const isMaxStrategy = isMoe && modelDefaults.moeOffloadStrategy === 'max'
    const c1 = formatWithSpaces(vramBudget.autoFitContext)
    // When Automatic Context Fill is "Auto" (--fit decides context and
    // layers at launch — --ctx-size is never even passed, see
    // buildLaunchArgs), the ctx-size field itself is blank, and the global
    // AutoFit Minimum floor does not apply either (the context is not set by
    // us) — so vramBudget.autoFitContext would otherwise be a placeholder
    // with no relation to what --fit actually picks at runtime. Rather than
    // present a number against a target that isn't real, this mode is
    // called out explicitly below and no fixed recommendation is shown.
    const isAutoFitAuto = autoCtxFill === 'auto'
    // Label depends on Dense vs MoE (vs MoE+"max" strategy).
    const line1Label = isAutoFitAuto
      ? 'Automatic Context Fill (--fit) is on — llama-server decides GPU layers and context together at launch, so a fixed recommendation doesn\'t apply here.'
      : !isMoe
        ? `${vramBudget.recommendedLayers}/${vramBudget.maxLayers} layers fit on your GPU with ${c1} context window`
        : isMaxStrategy
          ? `${vramBudget.recommendedLayers}/${vramBudget.maxLayers} Layers need to be Forced onto CPU Layers to fit ${c1} context window`
          : `${vramBudget.recommendedLayers}/${vramBudget.maxLayers} Layers need to be offloaded to GPU to fit ${c1} context window`
    return (
      <div className="vram-info-banner">
        <Gauge size={13} />
        {/* Free VRAM is only meaningful on a system that actually has VRAM
            hardware (totalVRAMMB > 0) — on a CPU-only / unified-memory
            system it's always 0 and only clutters the banner. Free RAM is
            always shown: it's what MoE and non-VRAM systems actually run
            against, and reflects the "use current memory state" switch the
            same way Free VRAM does. Total (VRAM+RAM combined) is only
            meaningful alongside an actual VRAM figure -- on a VRAM-less
            system it would just restate Free RAM. */}
        {vramBudget.totalVRAMMB > 0 && (
          <span title="Free VRAM + Free RAM combined">
            Total: {(vramBudget.vramAvailable + vramBudget.freeRAMMB).toLocaleString()} MB
          </span>
        )}
        {vramBudget.totalVRAMMB > 0 && <span>Free VRAM: {vramBudget.vramAvailable.toLocaleString()} MB</span>}
        <span>Free RAM: {vramBudget.freeRAMMB.toLocaleString()} MB</span>
        <span title="Model weight memory (≈ file size, mmap upper bound)">
          W: <strong>{Math.round(kv.weightMB || 0).toLocaleString()}</strong> MB
        </span>
        {perLayerEmbdMB > 0 && (
          <span title="Per-layer token embeddings (the n-gram table) stay on the CPU and are read from the file as needed, so they are not counted in W, in the layers that fit or in the context fill.">
            + <strong>{perLayerEmbdMB.toLocaleString()}</strong> MB n-gram table read from disk
          </span>
        )}
        <span title={`KV cache — ${kv.kvArchitecture === 'mla' ? 'MLA' : kv.kvArchitecture.toUpperCase()} architecture, ${kv.bytesPerKvElement.toFixed(3)} bytes/elem × ctx × layers`}>
          KV: <strong>{Math.round(vramBudget.vramKV).toLocaleString()}</strong> MB
          <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 4 }}>
            ({kv.kvArchitecture === 'mla' ? 'MLA' : kv.kvArchitecture.toUpperCase()} · {kv.bytesPerKvElement.toFixed(3)} B/e)
          </span>
        </span>
        {vramBudget.vramMM > 0 && <span>mmproj: {Math.round(vramBudget.vramMM).toLocaleString()} MB</span>}
        <span title="Compute & batch buffers — conservative 10% of W+KV (min 512 MB)">
          B: {Math.round(kv.computeBufferMB || 0).toLocaleString()} MB
        </span>
        <span title="Runtime overhead — CUDA context + mmap + tokenizer">
          O: {Math.round(kv.overheadMB || 0).toLocaleString()} MB
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <span style={{ flex: 1 }}>{line1Label}</span>
          {!isAutoFitAuto && (
            <button
              type="button"
              className="vram-apply-btn"
              title="Apply this recommendation"
              onClick={applyLine1Recommendation}
              disabled={disabled}
            >
              <Check size={11} />
            </button>
          )}
        </div>
        {/* This projection only makes sense for Dense models — for MoE, the
            model is often much larger than total VRAM by design (that's the
            point of MoE), so "put everything on GPU, get a huge context in
            RAM" is nonsensical: RAM is slower, and for MoE we always want the
            fast tier (VRAM) prioritized for KV, never RAM for context. */}
        {maxFitResult && !isMoe && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
            <span style={{ flex: 1 }}>
              With {maxFitResult.layers}/{maxFitResult.maxLayers} GPU Offload Layers, context window of {formatWithSpaces(maxFitResult.context)} will fit into the {maxFitResult.usedVRAM ? 'VRAM' : 'RAM'}
            </span>
            <button
              type="button"
              className="vram-apply-btn"
              title="Apply this recommendation"
              onClick={applyLine2Recommendation}
              disabled={disabled}
            >
              <Check size={11} />
            </button>
          </div>
        )}
        {vramBudget.modelFitsFully && <span style={{ color: 'var(--success)' }}>✓ Full offload</span>}
        {vramBudget.warning && <span style={{ color: 'var(--danger)' }}><AlertTriangle size={11} /> {vramBudget.warning}</span>}
      </div>
    )
  }

  // The widgets above the list. The card names the ones to show, in order (params.chrome).
  const headerSlots: Record<string, React.ReactNode> = {
    // 3-way Settings toggle: FULL AUTO / Quick / Manual (stored as 'clear'). FULL AUTO's
    // label stacks "FULL" and "AUTO" vertically to save horizontal space.
    'preset-bar': (
      <PresetRoleToggle
        presets={cardLayout?.presets ?? []}
        active={derivedPresetMode}
        onApply={p => p.role === 'auto' ? handleFullAutoPreset() : p.role === 'quick' ? handleQuickPreset() : handleClearPreset()}
        disabled={disabled}
      />
    ),
    'view-toggle': (
      <SegmentedToggle
        label="Parameters:"
        options={[
          { value: 'common', label: 'Common' },
          { value: 'full', label: 'Full' }
        ]}
        value={paramViewMode}
        onChange={v => setParamViewMode(v as 'common' | 'full')}
        disabled={disabled}
      />
    ),
    'locked-note': disabled && isRunning && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', marginBottom: 12, borderRadius: 8, background: 'var(--surface-2, rgba(255,255,255,0.04))', border: '1px solid var(--border, rgba(255,255,255,0.08))', color: 'var(--text-muted)', fontSize: 12 }}>
          <Lock size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
          Parameters are locked while the model is running. Stop it first to make changes.
        </div>
      ),
    'cpu-info': cpuInfo && (
        <div className="cpu-info-banner">
          <Cpu size={13} />
          <span>{cpuInfo.modelName}</span>
          <span className="cpu-info-cores">{cpuInfo.physicalCores} physical / {cpuInfo.logicalCores} logical cores</span>
          <span className="cpu-info-rec">Thread slider max: {cpuInfo.physicalCores > 0 ? cpuInfo.physicalCores : 'none'} · Recommended: {recommendedThreads}</span>
        </div>
      ),
    'model-info': meta && (
        <div className="cpu-info-banner">
          <Layers size={13} />
          <span>{meta.modelName || 'Unknown model'}</span>
          {meta.blockCount && <span className="cpu-info-cores">{meta.blockCount} layers</span>}
          {meta.contextLength && <span className="cpu-info-cores">Model supports up to {meta.contextLength.toLocaleString()} tokens</span>}
          {meta.fileType && (() => {
            const filenameLabel = (meta as any).fileTypeFilenameHint as string | null | undefined
            // `meta.fileType` is now the
            // internal general.file_type value whenever available — this is
            // what llama-server itself reports/uses when loading the model,
            // so our display matches llama-server's own logs. Unsloth
            // Dynamic/mixed quants (e.g. "UD-Q3_K_XL" in the filename) mix
            // bit-widths per-tensor, so the internal "dominant type" enum can
            // legitimately differ from that marketing label — when it does,
            // show BOTH, clearly labeled, instead of silently picking one.
            return (
              <span className="cpu-info-cores" title="Dominant quantization (general.file_type) — matches what llama-server itself reports when loading this model">
                Quant: <strong>{meta.fileType}</strong>
                {filenameLabel && filenameLabel !== meta.fileType && (
                  <span style={{ opacity: 0.7 }} title={`Filename says "${filenameLabel}". Dynamic/mixed quants intentionally use different bit-widths per tensor, so this can legitimately differ from the internal dominant-type metadata above — llama-server itself will report "${meta.fileType}", not "${filenameLabel}".`}>
                    {' '}(filename: {filenameLabel})
                  </span>
                )}
              </span>
            )
          })()}
          {meta.kvLoraRank ? (
            <span className="cpu-info-cores" title="MLA attention: kv_lora_rank + qk_rope_head_dim">
              MLA: {meta.kvLoraRank}+{meta.qkRopeHeadDim || 0} latent dims
            </span>
          ) : (meta.headCountKv && (meta.keyLength || meta.hiddenSize) && (
            <span className="cpu-info-cores" title="Attention geometry used for BPW-accurate KV math">
              KV: {meta.headCountKv}h × {(meta.keyLength || (meta.hiddenSize! / (meta.headCount || 1)))}d
              {meta.valueLength && meta.valueLength !== (meta.keyLength || (meta.hiddenSize! / (meta.headCount || 1))) ? `/${meta.valueLength}d` : ''}
            </span>
          ))}
          {meta.slidingWindow && meta.slidingWindow > 0 && (
            <span className="cpu-info-cores" title="Sliding-window attention caps KV at this many tokens per SWA layer">
              SWA: {meta.slidingWindow.toLocaleString()}
            </span>
          )}
          {meta.isMoe
            ? <span style={{ color: 'var(--warning)' }}>MoE: {meta.expertCount || '?'} experts{meta.expertUsedCount ? ` (${meta.expertUsedCount} active)` : ''}</span>
            : <span className="cpu-info-cores" style={{ color: 'var(--success)' }}>Dense</span>}
        </div>
      ),
    'vram-budget': renderVramInfo()
  }
  const topSlots: Record<string, React.ReactNode> = {
    'memory-control': renderMemoryEngineBlock(),
    'search': (
      <ParamSearchBox value={searchQuery} onChange={setSearchQuery} disabled={layoutEditing} />
    )
  }
  const slotsOf = (names: string[] | undefined, slots: Record<string, React.ReactNode>) =>
    (names ?? []).map(n => <React.Fragment key={n}>{slots[n]}</React.Fragment>)
  const headerContent = <>{slotsOf(cardLayout?.chrome.header, headerSlots)}</>

  // Custom blocks sit in the section their flags belong to; while searching, a block shows if the query matches its keywords.
  const query = listQuery.trim().toLowerCase()
  interface ParamBlock { id: string; title: string; keywords: string; node: React.ReactNode }
  // A block the generic component draws, as in any card's editor.
  const genericCtx: CardContext = { ...emptyCardContext(cardPlatform()), system: buildSystemContext(cardPlatform(), reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB), vramInfo as any, cpuInfo), args, model: buildModelContext(effectiveModelPath, meta) }
  const schemaParams = new Map<string, CommandParam>((commandsSchema?.categories ?? []).flatMap(c => c.commands).map(p => [p.arg, p]))
  const renderGenericBlock = (block: CardBlock | undefined) => {
    const Block = block ? BLOCK_COMPONENTS[block.kind] : undefined
    return block && Block ? <Block {...({ block, params: schemaParams, shown: args, args, ctx: genericCtx, disabled, isDisabled: () => false, update: (_c: unknown, arg: string, value: unknown) => { const next = { ...args }; if (value === null || value === undefined || value === '') delete next[arg]; else next[arg] = value; commit(next) }, commit, argsRef, backend: devBackend, server: { port: templatePort, overrides: serverOverrides, conflict: onServerPortChange ? null : findPortConflict(cards, templatePort, templateId), onPortChange: (p: number) => { if (onServerPortChange) onServerPortChange(p); else commit(args, { patch: { serverPort: p } }) } }, rowChanged: isChanged, rowReset: handleReset, templateId, backendKey: effectiveBackend?.backendKey, renderField: renderCommand, text: '' } as any)} /> : null
  }
  // A section's blocks in the card's order; a block the card leaves out of Common is not in that view.
  const blocksOf = (section: string): ParamBlock[] =>
    (cardLayout?.blocks ?? [])
      .filter(b => b.section === section && !(b.common === false && paramViewMode !== 'full' && !layoutEditing))
      .map(b => ({ id: b.id, title: b.title, keywords: b.keywords, node: renderGenericBlock(b.block) }))
  const customArgs: ParamBlock = {
    id: 'custom-args', title: 'Custom Arguments', keywords: 'custom arguments args flags command line',
    node: <CustomArgsEditor value={customArgsText} schema={commandsSchema} disabled={disabled} onChange={setCustomArgsText} onImport={importCustomArgs} />
  }
  const shownBlocks = (blocks: ParamBlock[]) =>
    blocks.filter(b => b.node != null && b.node !== false && (!query || b.keywords.includes(query)))
  // Edit Layout lists every parameter so its place is kept, but only shows the ones in the current view.
  const hiddenRows = layoutEditing && paramViewMode !== 'full'
    ? new Set(paramSections.flatMap(sec => sec.rows).filter(r => !COMMON_VISIBLE.has(r.arg)).map(r => r.arg))
    : undefined
  const layoutSections: LayoutSection<CommandParam>[] = [
    ...paramSections.map(sec => ({
      key: sec.key,
      title: sec.title,
      icon: iconMap[sec.icon],
      rows: sec.rows,
      blocks: shownBlocks(blocksOf(sec.key))
    })),
    { key: 'Custom Arguments', title: 'Custom Arguments', rows: [], blocks: shownBlocks([customArgs]), hideTitle: true }
  ]

  return (
    <div className="params-editor-container">
      {headerPortalTarget ? createPortal(headerContent, headerPortalTarget) : headerContent}
      {slotsOf(cardLayout?.chrome.top, topSlots)}
      <LayoutSections
        engine="llama.cpp"
        sections={layoutSections}
        editing={layoutEditing}
        hiddenRows={hiddenRows}
        dimmed={disabled}
        renderRow={renderCommand}
        className="params-scroll-area"
        emptyText="No parameters matched your search."
      />
      <CommandPreview program="llama-server" tokens={previewTokens} />
    </div>
  )
}
