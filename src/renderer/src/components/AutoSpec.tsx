import { useEffect, useMemo, type ReactElement } from 'react'
import { FolderOpen, Gauge, RotateCcw, Sparkles } from 'lucide-react'
import { useStore } from '../store/useStore'
import SelectMenu from './SelectMenu'
import HybridSlider from './HybridSlider'
import { SPEC_TIER_DEFS, type SpecTierDef } from '../../../shared/specTiers'
import { applyNgramModifierToggle, buildSpecTypeValue } from '../../../shared/specToggles'
import { SPEC_DRAFT_K_ARG, SPEC_DRAFT_V_ARG, applySpecDraftKvDefaults } from '../../../shared/specDraftKv'
import { defaultKvQuantFor } from '../../../shared/presetBaselines'
import type { BlockEnv } from './CardBlocks'

// The speculative decoding block with the app's own handling of the llama.cpp engine (`auto`): the method is
// found from the model's files and its own metadata and applied once, the tier table gives each method its draft
// settings, the n-gram modifiers stack on --spec-type, and the draft model's KV cache types follow the build's.

// Reusable on/off block for a stackable n-gram speculative-decoding modifier (ngram-map-k4v, ngram-mod) — a toggle
// that, when on, reveals a slider+input row per llama.cpp flag, each seeded with llama.cpp's own documented
// default the first time it's turned on.
function NgramModifierBlock({ title, flagPrefix, enabled, onToggle, disabled, fields, args, handleUpdate }: {
  title: string
  flagPrefix: string
  enabled: boolean
  onToggle: (on: boolean) => void
  disabled?: boolean
  fields: { key: string; label: string; def: number }[]
  args: Record<string, any>
  handleUpdate: (arg: string, value: any) => void
}) {
  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: disabled ? 'not-allowed' : 'pointer' }}>
        <input type="checkbox" checked={enabled} disabled={disabled} onChange={e => onToggle(e.target.checked)} />
        <span style={{ fontSize: 12, fontWeight: 600 }}>{title}</span>
        <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{flagPrefix}...</span>
      </label>
      {enabled && (
        <div style={{ marginTop: 4, marginLeft: 22 }}>
          {fields.map(f => {
            const arg = `${flagPrefix}-${f.key}`
            const val = args[arg] ?? f.def
            const changed = val !== f.def
            return (
              <div key={arg} className={`cmd-row cmd-row-flat cmd-row-hybrid ${changed ? 'changed-param' : ''}`}>
                {changed && <div className="changed-indicator" />}
                <div className="cmd-label-group"><div className="cmd-label">{f.label}</div><div className="cmd-arg">{arg}</div></div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                  <HybridSlider value={val} min={0} max={Math.max(256, f.def * 4)} step={1} onChange={v => handleUpdate(arg, v)} defaultVal={f.def} disabled={disabled} />
                  {changed && (
                    <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }}
                      onClick={() => handleUpdate(arg, f.def)}
                      disabled={disabled}
                      title={`Reset to default (${f.def})`}>
                      <RotateCcw size={12} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function AutoSpec({ block: b, params, args, ctx, disabled, commit, argsRef, templateId, backendKey }: BlockEnv) {
  const detectedSpeculation = useStore(s => s.detectedSpeculation)
  const setDetectedSpeculation = useStore(s => s.setDetectedSpeculation)
  const markSpeculationApplied = useStore(s => s.markSpeculationApplied)
  const modelPath = ctx.model?.path ?? ''
  const hasNativeMtp = !!ctx.model?.hasMtp
  const defaultKv = defaultKvQuantFor(backendKey)

  // Tier 1 (embedded native MTP) is a static fact of the model's own GGUF metadata. Sidecar files (tiers 2-6) are
  // files in the model's folder that can come and go, so that part is scanned live whenever the model changes or
  // its metadata finishes loading, and a fresh result is always written, so a stale one can never get stuck.
  useEffect(() => {
    if (!modelPath || disabled) return
    window.api?.detectSpeculation?.(modelPath, hasNativeMtp).then(res => {
      if (res) setDetectedSpeculation(modelPath, res)
    }).catch(() => {})
  }, [modelPath, disabled, hasNativeMtp, setDetectedSpeculation])

  // --spec-type is a comma-separated list: one of the mutually exclusive primary method flags plus the additive,
  // stackable n-gram modifiers.
  const specTypeSegments: string[] = useMemo(() => {
    const v = args['--spec-type']
    return typeof v === 'string' && v.length > 0 ? v.split(',').map(s => s.trim()).filter(Boolean) : []
  }, [args])
  const currentTier: SpecTierDef = useMemo(() => {
    for (const seg of specTypeSegments) {
      const match = SPEC_TIER_DEFS.find(t => t.flag === seg)
      if (match) return match
    }
    return SPEC_TIER_DEFS[0]
  }, [specTypeSegments])
  const ngramMapK4vOn = specTypeSegments.includes('ngram-map-k4v')
  const ngramModOn = specTypeSegments.includes('ngram-mod')

  // Applying the detected method is continuously reactive, which is resilient against transient failures, but
  // choosing Off (or another method or file) would look like "never touched" the moment the primary segment
  // changes. __spec_manual is set the moment the user picks any primary method, Off included, so auto-apply only
  // fires once, before an explicit choice. Deferred a tick, as the other blocks that fix things on mount do: the
  // editor's own effects of this flush put its copy of the arguments back to what the render had.
  useEffect(() => {
    if (!modelPath || disabled) return
    const timer = setTimeout(() => {
      const curArgs = argsRef?.current ?? args
      if (curArgs['__spec_manual'] === true) return
      const detected = detectedSpeculation[modelPath]
      if (!detected || detected.tier === 0) return
      if (curArgs['--spec-type'] !== undefined) return
      const tierDef = SPEC_TIER_DEFS.find(t => t.method === detected.method)
      if (!tierDef?.flag) return
      const newArgs: Record<string, unknown> = { ...curArgs, '--spec-type': tierDef.flag }
      // Sidecar tiers also point --spec-draft-model at the detected file; the draft settings are the tier's own.
      if (detected.path) newArgs['--spec-draft-model'] = detected.path
      newArgs['--spec-draft-n-max'] = tierDef.draftMax
      newArgs['--spec-draft-n-min'] = tierDef.draftMin
      newArgs['--spec-draft-p-min'] = tierDef.draftPMin
      commit(applySpecDraftKvDefaults(newArgs, backendKey), { silent: true })
    }, 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelPath, disabled, detectedSpeculation, args])

  const put = (arg: string, value: unknown): void => {
    const next = { ...args }
    if (value === null || value === false || value === '') delete next[arg]
    else next[arg] = value
    commit(next)
  }

  // Selecting a primary method (Off / Native MTP / Draft Model / ...), mutually exclusive with each other, but
  // keeping whichever n-gram modifiers were already stacked on top.
  const setTier = (tierDef: SpecTierDef, sidecarPath?: string | null): void => {
    const next: Record<string, unknown> = { ...args }
    next['__spec_manual'] = true
    next['--spec-type'] = buildSpecTypeValue(tierDef.flag, ngramMapK4vOn, ngramModOn) || undefined
    if (!next['--spec-type']) delete next['--spec-type']
    if (tierDef.tier === 0) {
      // The draft settings only mean something paired with an active primary method.
      delete next['--spec-draft-model']
      delete next['--spec-draft-n-max']
      delete next['--spec-draft-n-min']
      delete next['--spec-draft-p-min']
    } else {
      // Draft-max/min/p-min act as the tier's own preset, applied whenever switching to it.
      next['--spec-draft-n-max'] = tierDef.draftMax
      next['--spec-draft-n-min'] = tierDef.draftMin
      next['--spec-draft-p-min'] = tierDef.draftPMin
      if (tierDef.tier >= 2) {
        // Sidecar tier: the given path (from a candidate) or whatever was already there.
        if (sidecarPath !== undefined) next['--spec-draft-model'] = sidecarPath || ''
        else if (!next['--spec-draft-model']) next['--spec-draft-model'] = ''
      } else {
        delete next['--spec-draft-model']  // native MTP is embedded, no sidecar file
      }
    }
    // The draft KV cache types are seeded with the backend's defaults while a method is on, removed when off.
    commit(applySpecDraftKvDefaults(next, backendKey))
    if (templateId) markSpeculationApplied(templateId, true)
  }
  const setNgram = (which: 'map-k4v' | 'mod', on: boolean): void => {
    const next = applyNgramModifierToggle(args, which, on)
    next['__spec_manual'] = true
    commit(next)
  }

  const detected = modelPath ? detectedSpeculation[modelPath] : null
  const candidates = detected?.candidates || []
  // draft-max/min/p-min are each tier's own preset: diffed against the SELECTED tier's values, with a reset button.
  const draftMaxVal = args['--spec-draft-n-max']
  const draftMinVal = args['--spec-draft-n-min']
  const draftPMinVal = args['--spec-draft-p-min']
  const differs = (v: unknown, def: number): boolean => currentTier.tier > 0 && v !== undefined && v !== '' && Number(v) !== def
  const draftMaxChanged = differs(draftMaxVal, currentTier.draftMax)
  const draftMinChanged = differs(draftMinVal, currentTier.draftMin)
  const draftPMinChanged = differs(draftPMinVal, currentTier.draftPMin)
  const draftRow = (changed: boolean, label: string, arg: string, node: ReactElement, def: number): ReactElement => (
    <div className={`cmd-row cmd-row-flat cmd-row-hybrid ${changed ? 'changed-param' : ''}`}>
      {changed && <div className="changed-indicator" />}
      <div className="cmd-label-group">
        <div className="cmd-label">{label}</div>
        <div className="cmd-arg">{arg}</div>
      </div>
      {node}
      {changed && <button type="button" className="cmd-reset-btn" onClick={() => put(arg, def)} disabled={disabled} title={`Reset to ${currentTier.label} default (${def})`}><RotateCcw size={12} /></button>}
    </div>
  )
  return (
    <div className="spec-widget">
      <div className="mmproj-widget-title"><Sparkles size={15} /> {b.label ?? 'Speculative Decoding'}</div>
      <div className="mmproj-widget-arg">--spec-type · Accelerate generation using draft tokens</div>
      <div className="spec-widget-row">
        <span className="mmproj-widget-label">Method</span>
        <SelectMenu
          variant="compact"
          style={{ width: 240, maxWidth: '100%' }}
          value={currentTier.method}
          options={SPEC_TIER_DEFS.map(t => ({ value: t.method, label: `${t.label}${t.tier > 0 ? ` (T${t.tier})` : ''}` }))}
          disabled={disabled}
          onChange={method => {
            const t = SPEC_TIER_DEFS.find(td => td.method === method) || SPEC_TIER_DEFS[0]
            // Exactly one detected candidate for this tier: its path is used; otherwise the existing/empty path
            // is left for the candidate list or the browse button below.
            const matching = candidates.find(c => c.method === t.method)
            setTier(t, matching ? matching.path : undefined)
          }}
        />
      </div>
      {detected && detected.tier > 0 && (
        <div className="spec-detected-info"><Gauge size={12} /> Auto-detected: {detected.reason} (applied automatically — highest tier found)</div>
      )}
      {/* Every sidecar file (and native MTP, if present) found alongside this model, so the user can switch to a
          LOWER tier, or a different file of the same tier, without fighting the auto-detected winner. */}
      {candidates.length > 1 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>All detected speculative decoding sources for this model:</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {candidates.map(c => {
              const tierDef = SPEC_TIER_DEFS.find(t => t.method === c.method)
              if (!tierDef) return null
              const isActive = currentTier.method === c.method && (tierDef.tier < 2 || args['--spec-draft-model'] === c.path)
              return (
                <button
                  type="button"
                  key={`${c.method}-${c.path || 'internal'}`}
                  className={`spec-candidate-btn ${isActive ? 'active' : ''}`}
                  onClick={() => setTier(tierDef, c.path)}
                  disabled={disabled}
                >
                  <span className="spec-candidate-tier">T{c.tier}</span>
                  <span className="spec-candidate-label">{c.label}</span>
                  <span className="spec-candidate-file">{c.name || '(embedded)'}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {currentTier.tier >= 2 && (
        <div className="spec-widget-row" style={{ marginTop: 8 }}>
          <span className="mmproj-widget-label">Sidecar file</span>
          <input
            type="text"
            className="cmd-input mono"
            style={{ flex: 1, fontSize: 12 }}
            value={String(args['--spec-draft-model'] || '')}
            placeholder="/path/to/draft-model.gguf"
            onChange={e => put('--spec-draft-model', e.target.value)}
            disabled={disabled}
          />
          <button type="button" className="btn btn-ghost btn-icon" title="Browse" disabled={disabled} onClick={async () => {
            const f = await window.api?.pickAnyFile?.()
            if (f) put('--spec-draft-model', f)
          }}>
            <FolderOpen size={14} />
          </button>
        </div>
      )}
      {currentTier.tier > 0 && (
        <div style={{ marginTop: 8 }}>
          {draftRow(draftMaxChanged, 'Max Draft Tokens', '--spec-draft-n-max',
            <HybridSlider value={(draftMaxVal ?? currentTier.draftMax) as number} min={0} max={128} step={1} onChange={v => put('--spec-draft-n-max', v)} defaultVal={currentTier.draftMax} disabled={disabled} />, currentTier.draftMax)}
          {draftRow(draftMinChanged, 'Min Draft Tokens', '--spec-draft-n-min',
            <HybridSlider value={(draftMinVal ?? currentTier.draftMin) as number} min={0} max={128} step={1} onChange={v => put('--spec-draft-n-min', v)} defaultVal={currentTier.draftMin} disabled={disabled} />, currentTier.draftMin)}
          {draftRow(draftPMinChanged, 'Draft Probability', '--spec-draft-p-min',
            <HybridSlider value={(draftPMinVal ?? currentTier.draftPMin) as number} min={0} max={1} step={0.01} onChange={v => put('--spec-draft-p-min', v)} defaultVal={currentTier.draftPMin} disabled={disabled} />, currentTier.draftPMin)}
          {/* Draft model KV cache types: the same option list as the target's KV Cache Type (per backend),
              defaulting to that backend's own KV default. Only shown while a method is on. */}
          {([['K', SPEC_DRAFT_K_ARG], ['V', SPEC_DRAFT_V_ARG]] as const).map(([side, arg]) => {
            const cur = typeof args[arg] === 'string' && args[arg] ? String(args[arg]) : defaultKv
            const options = params.get(arg)?.options ?? []
            const changed = cur !== defaultKv
            return (
              <div key={arg} className={`cmd-row cmd-row-flat ${changed ? 'changed-param' : ''}`}>
                {changed && <div className="changed-indicator" />}
                <div className="cmd-label-group">
                  <div className="cmd-label">Draft Model KV Cache Type ({side})</div>
                  <div className="cmd-arg">{side === 'K' ? '-ctkd, ' : '-ctvd, '}{arg}</div>
                </div>
                <SelectMenu
                  variant="compact"
                  style={{ width: 160, maxWidth: '100%' }}
                  value={cur}
                  disabled={disabled}
                  onChange={v => put(arg, v)}
                  options={[...options, ...(options.includes(cur) ? [] : [cur])].map(opt => ({ value: opt, label: opt }))}
                />
                {changed && <button type="button" className="cmd-reset-btn" onClick={() => put(arg, defaultKv)} disabled={disabled} title={`Reset to ${defaultKv} (this backend's KV default)`}><RotateCcw size={12} /></button>}
              </div>
            )
          })}
        </div>
      )}
      {currentTier.method === 'draft-model' && !args['--spec-draft-model'] && (
        <div style={{ fontSize: 11, color: 'var(--warning)', marginTop: 6 }}>A draft model path (--spec-draft-model) is required for this method.</div>
      )}

      {/* Stackable n-gram modifiers: these ADD to --spec-type (comma-separated) alongside whatever primary method
          is selected above (including "Off": n-gram-only speculative decoding is valid), per llama.cpp's stacking. */}
      <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
          Stackable modifiers — combine with the method above
        </div>
        <NgramModifierBlock
          title="N-gram Map (K4V)"
          flagPrefix="--spec-ngram-map-k4v"
          enabled={ngramMapK4vOn}
          onToggle={on => setNgram('map-k4v', on)}
          disabled={disabled}
          fields={[
            { key: 'size-n', label: 'Match Window Size', def: 12 },
            { key: 'size-m', label: 'Map Table Size', def: 48 },
            { key: 'min-hits', label: 'Minimum Hits', def: 1 }
          ]}
          args={args}
          handleUpdate={put}
        />
        <NgramModifierBlock
          title="N-gram Modifier"
          flagPrefix="--spec-ngram-mod"
          enabled={ngramModOn}
          onToggle={on => setNgram('mod', on)}
          disabled={disabled}
          fields={[
            { key: 'n-match', label: 'Match Length', def: 24 },
            { key: 'n-min', label: 'Minimum N-gram Size', def: 48 },
            { key: 'n-max', label: 'Maximum N-gram Size', def: 64 }
          ]}
          args={args}
          handleUpdate={put}
        />
      </div>
    </div>
  )
}
