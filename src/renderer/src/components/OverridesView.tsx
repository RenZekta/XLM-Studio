import React, { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import { Link2, Database, Shield, Copy, Check, Server, Save } from 'lucide-react'
import SegmentedToggle from './SegmentedToggle'
import CardOverridesPanel from './CardOverridesPanel'
import HybridSlider from './HybridSlider'
import { DEFAULT_CONTEXT_DENSE, DEFAULT_CONTEXT_MOE } from '../../../shared/cardGlobals'
import { ENGINE_IDS, engineDef, type EngineId } from '../../../shared/engines'
import { formatWithSpaces, parseSpacedNumber, CONTEXT_POWER_OF_TWO_STEPS, snapToNearestPowerOfTwo, indexOnLadder, ladderUpTo } from '../utils/contextFormat'


// Base URL field — LM Studio style.
// REST (not focused): the whole URL "http://localhost:<port>/v1" is one
//   continuous white string (a single link, no breaks). A copy button sits
//   on the RIGHT inside the box.
// FOCUSED (editing the port): "http://localhost:" turns gray, the port is
//   white/editable, and "/v1" is pushed to the right border (gray, static
//   suffix). The copy button disappears to make room for /v1 at the right.
//   A blue/purple focus glow highlights the box.
function BaseUrlField({ port, onPortChange, onPortBlur }: {
  port: number
  onPortChange: (p: number) => void
  onPortBlur: () => void
}) {
  const [focused, setFocused] = useState(false)
  const [copied, setCopied] = useState(false)
  // Edited as text so an empty field is representable mid-edit; the committed
  // port only changes once the draft is a valid number.
  const [draft, setDraft] = useState(String(port))
  const inputRef = useRef<HTMLInputElement>(null)
  const fullUrl = `http://localhost:${port}/v1`

  useEffect(() => { if (!focused) setDraft(String(port)) }, [port, focused])

  // The whole box is one click target for the port: a press anywhere outside
  // the input and copy button focuses it and puts the caret on whichever side
  // of the digits is nearer the press. preventDefault keeps an already-focused
  // input from blurring. setSelectionRange is why this is a text input;
  // type=number throws on it.
  function handleBoxMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    const input = inputRef.current
    if (!input || e.target === input) return
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const rect = input.getBoundingClientRect()
    const atStart = e.clientX < rect.left + rect.width / 2
    input.focus()
    const pos = atStart ? 0 : input.value.length
    input.setSelectionRange(pos, pos)
  }

  function handleDraftChange(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 5)
    if (digits === '') { setDraft(''); return }
    const p = Math.min(65535, Math.max(1, Number(digits)))
    setDraft(String(p) === digits ? digits : String(p))
    onPortChange(p)
  }
  function handleCopy() {
    navigator.clipboard.writeText(fullUrl).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div
      className="base-url-field-lm"
      onMouseDown={handleBoxMouseDown}
      style={{
        display: 'flex', alignItems: 'center', cursor: 'text',
        width: '100%', maxWidth: 420, height: 36,
        border: `1px solid ${focused ? 'var(--info-blue, #3b82f6)' : 'var(--border)'}`,
        borderRadius: 'var(--radius-sm)',
        background: 'var(--surface)',
        boxShadow: focused ? '0 0 0 3px rgba(59,130,246,.18)' : 'none',
        transition: 'border-color 150ms, box-shadow 150ms',
        fontFamily: 'var(--font-mono)', fontSize: 13,
        overflow: 'hidden'
      }}
    >
      {/* "http://localhost:" — white in rest, gray when focused (editing). */}
      <span
        style={{
          padding: '0 0 0 10px',
          color: focused ? 'var(--text-muted)' : 'var(--text)',
          whiteSpace: 'nowrap', userSelect: 'none'
        }}
      >
        http://localhost:
      </span>
      {/* The port — inline transparent input. White in both states. */}
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        value={draft}
        onFocus={() => setFocused(true)}
        onChange={(e) => handleDraftChange(e.target.value)}
        onBlur={() => {
          setFocused(false)
          if (draft === '') setDraft(String(port))
          onPortBlur()
        }}
        style={{
          width: `${Math.max(1, draft.length)}ch`,
          minWidth: '1ch',
          border: 'none', outline: 'none', background: 'transparent',
          textAlign: 'center',
          fontFamily: 'var(--font-mono)', fontSize: 13,
          color: 'var(--text)', fontWeight: 600,
          padding: 0, flexGrow: 0
        }}
        title="Port number (1-65535)"
      />
      {/* Right side: in REST show "/v1" + copy button as one continuous white
          link. When FOCUSED, push "/v1" to the right border (gray) and hide the
          copy button (it would collide). */}
      {!focused ? (
        <>
          <span style={{ padding: '0 2px', color: 'var(--text)', whiteSpace: 'nowrap', userSelect: 'none' }}>
            /v1
          </span>
          <button
            type="button"
            onClick={handleCopy}
            title="Copy URL"
            style={{
              flexShrink: 0, width: 34, height: '100%', marginLeft: 'auto',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: 'none', borderLeft: '1px solid var(--border)',
              background: 'transparent', cursor: 'pointer',
              color: copied ? 'var(--success)' : 'var(--text-muted)'
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </>
      ) : (
        <span style={{ padding: '0 10px 0 4px', color: 'var(--text-muted)', whiteSpace: 'nowrap', userSelect: 'none', marginLeft: 'auto' }}>
          /v1
        </span>
      )}
    </div>
  )
}

export default function OverridesView() {
  const {
    modelDefaults, setModelDefaults, baseUrlOverride, setBaseUrlOverride, cpuInfo,
    vramInfo, systemRam, kvCacheCheckpoints, setKvCacheCheckpoints, engineOverrides
  } = useStore()
  // "Recommended CPU Threads override" — local text-input draft state so
  // the user can type any % while editing, snapping to a whole-core-accurate
  // value only on Enter/blur (not on every keystroke).
  const [cpuThreadsPercentDraft, setCpuThreadsPercentDraft] = useState<string | null>(null)
  // "Parallel Sequences override" — draft-input state, keyed per slider
  // (unified/dense/moe) since Separate mode needs two independent drafts.
  const [parallelValueDraft, setParallelValueDraft] = useState<Record<string, string | null> | null>(null)
  const [engineTab, setEngineTab] = useState<EngineId>('llama.cpp')
  // Strata's own override (parallel requests); null = off.
  const [strataParallel, setStrataParallel] = useState<number | null>(null)
  const [strataParallelDraft, setStrataParallelDraft] = useState<string | null>(null)
  useEffect(() => {
    window.api.getEngineSettings().then(e => setStrataParallel(e.strata.parallelOverride)).catch(() => {})
  }, [])
  function saveStrataParallel(v: number | null) {
    setStrataParallel(v)
    window.api.setStrataSettings({ parallelOverride: v }).catch(() => {})
  }
  // How many of an engine's overrides are on, shown on its tab so a setting
  // on a tab you are not looking at is never invisible.
  const activeOverrides: Record<EngineId, number> = {
    'llama.cpp': [kvCacheCheckpoints?.enabled, modelDefaults.parallelOverrideEnabled, modelDefaults.autoFitEnabled,
      modelDefaults.cpuThreadsOverrideEnabled, modelDefaults.mmprojOffloadToRam].filter(Boolean).length,
    strata: strataParallel !== null ? 1 : 0
  }
  for (const id of Object.keys(engineOverrides)) if (id !== 'llama.cpp' && id !== 'strata') activeOverrides[id] = Object.keys(engineOverrides[id] ?? {}).length

  return (
    <div className="max-w-3xl">
      <div className="page-header">
        <div>
          <h1 className="page-title">Overrides</h1>
          <p className="page-subtitle">Global settings that override or influence per-template values across every model.</p>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-title"><Link2 /> Base URL Override</div>
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div>
              <div className="settings-row-label">Enable Base URL override</div>
              <div className="settings-row-sub">Force every launched backend onto a single port. The server listens at <code>http://localhost:&lt;port&gt;/v1</code>.</div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={baseUrlOverride.enabled} onChange={async (e) => {
                  const o = { ...baseUrlOverride, enabled: e.target.checked }
                  setBaseUrlOverride(o); try { await window.api?.setBaseUrlOverride?.(o) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>

          {/* Base URL shown as one continuous string, LM Studio style, with the
              port as an inline transparent input. A copy button sits on the
              LEFT, visible when the input isn't focused; a focus glow
              highlights the box when it is. */}
          <div style={{ width: '100%' }}>
            <BaseUrlField
              port={baseUrlOverride.port}
              onPortChange={async (p) => {
                const o = { ...baseUrlOverride, port: p }
                setBaseUrlOverride(o)
              }}
              onPortBlur={async () => { try { await window.api?.setBaseUrlOverride?.(baseUrlOverride) } catch {} }}
            />
            <div className="form-hint">Only the port number is editable. Click anywhere in the box to edit it, or use the copy button to copy the full URL.</div>
          </div>

          {/* Serve on local network */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div>
              <div className="settings-row-label">Serve on local network</div>
              <div className="settings-row-sub">Bind to <code>0.0.0.0</code> so other devices on your LAN can reach the server.</div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={!!baseUrlOverride.serveOnLocalNetwork} onChange={async (e) => {
                  const o = { ...baseUrlOverride, serveOnLocalNetwork: e.target.checked }
                  setBaseUrlOverride(o); try { await window.api?.setBaseUrlOverride?.(o) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>

          {/* API Key */}
          <div style={{ width: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <div>
                <div className="settings-row-label">API Key</div>
                <div className="settings-row-sub">Require an API key for all requests (adds <code>--api-key</code>).</div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle">
                  <input type="checkbox" checked={!!baseUrlOverride.apiKeyEnabled} onChange={async (e) => {
                    const o = { ...baseUrlOverride, apiKeyEnabled: e.target.checked }
                    setBaseUrlOverride(o); try { await window.api?.setBaseUrlOverride?.(o) } catch {}
                  }} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>
            {baseUrlOverride.apiKeyEnabled && (
              <input
                type="text"
                className="form-input"
                style={{ width: '100%', marginTop: 8, fontFamily: 'var(--font-mono)', fontSize: 13 }}
                value={baseUrlOverride.apiKey}
                placeholder="sk-..."
                onChange={async (e) => {
                  const o = { ...baseUrlOverride, apiKey: e.target.value }
                  setBaseUrlOverride(o)
                }}
                onBlur={async () => { try { await window.api?.setBaseUrlOverride?.(baseUrlOverride) } catch {} }}
              />
            )}
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-title"><Database /> Default Context</div>
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'stretch', gap: 14 }}>
          <div className="settings-row-sub" style={{ marginTop: -4 }}>
            The context a new Template asks for under Quick, on every engine. A value above the model's own context is capped at it. 0 leaves the context to the engine (no flag).
          </div>
          {([
            { label: 'Dense models', use2x: modelDefaults.defaultContextDense2x ?? false, twoXField: 'defaultContextDense2x', useMax: modelDefaults.defaultContextDenseMax ?? false, maxField: 'defaultContextDenseMax', value: modelDefaults.defaultContextDense ?? DEFAULT_CONTEXT_DENSE, valueField: 'defaultContextDense' },
            { label: 'MoE models', use2x: modelDefaults.defaultContextMoe2x ?? false, twoXField: 'defaultContextMoe2x', useMax: modelDefaults.defaultContextMoeMax ?? true, maxField: 'defaultContextMoeMax', value: modelDefaults.defaultContextMoe ?? DEFAULT_CONTEXT_MOE, valueField: 'defaultContextMoe' }
          ] as const).map(k => {
            const save = async (patch: Record<string, unknown>) => {
              const d = { ...modelDefaults, ...patch }
              setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
            }
            return (
              <div key={k.valueField} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div className="settings-row-label">{k.label}</div>
                    <div className="settings-row-sub">Use the model's maximum context</div>
                  </div>
                  <div className="toggle-wrap">
                    <label className="toggle">
                      <input type="checkbox" checked={k.useMax} onChange={e => save({ [k.maxField]: e.target.checked })} />
                      <span className="toggle-track"></span><span className="toggle-thumb"></span>
                    </label>
                  </div>
                </div>
                {!k.useMax && (
                  <>
                    <HybridSlider
                      value={k.value} min={0} max={1048576} step={1024} useSpacedFormat
                      use2xIncrements={k.use2x} ladderSteps={CONTEXT_POWER_OF_TWO_STEPS}
                      onChange={v => save({ [k.valueField]: Math.max(0, Math.min(1048576, Math.round(Number(v) || 0))) })}
                    />
                    {/* The same switch the engine cards have: the slider moves along 2k, 4k, 8k, ... */}
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', cursor: 'pointer' }}>
                      <input type="checkbox" checked={k.use2x} onChange={e => {
                        const on = e.target.checked
                        save({ [k.twoXField]: on, ...(on && k.value > 0 ? { [k.valueField]: snapToNearestPowerOfTwo(k.value, ladderUpTo(1048576, CONTEXT_POWER_OF_TWO_STEPS)) } : {}) })
                      }} />
                      Use 2x increments
                    </label>
                  </>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-title"><Shield /> Model Loading Guardrails</div>
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
          {[
            { mode: 'off', label: 'OFF (Not Recommended)', hint: 'No precautions against system overload' },
            { mode: 'relaxed', label: 'Relaxed', hint: 'Mild precautions against system overload' },
            { mode: 'balanced', label: 'Balanced', hint: 'Moderate precautions against system overload' },
            { mode: 'strict', label: 'Strict', hint: 'Strong precautions against system overload' },
            { mode: 'custom', label: 'Custom', hint: 'Set your own limit for maximum model size that can be loaded' }
          ].map(opt => (
            <label key={opt.mode} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', width: '100%' }}>
              <input type="radio" name="guardrail" value={opt.mode} checked={modelDefaults.guardrailMode === opt.mode}
                onChange={async (e) => {
                  const d = { ...modelDefaults, guardrailMode: e.target.value }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} style={{ marginTop: 2 }} />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{opt.label}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{opt.hint}</div>
              </div>
            </label>
          ))}
          {modelDefaults.guardrailMode === 'custom' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <span style={{ fontSize: 12 }}>Max model size (GB):</span>
              <input type="number" className="form-input" style={{ width: 100, textAlign: 'center' }} min={0} step={0.5} value={modelDefaults.customMaxSizeGB}
                onChange={async (e) => {
                  const d = { ...modelDefaults, customMaxSizeGB: Number(e.target.value) }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} />
            </div>
          )}
          {vramInfo && systemRam && (() => {
            // Vendor-aware label — no longer hardcodes "NVIDIA GPU" when an AMD /
            // Intel / unknown GPU is present (fix for RX 9070 XT being reported as
            // "NVIDIA GPU (0 MB VRAM)").
            const gpuLabel = vramInfo.gpuName
              || (vramInfo.vendor ? `${vramInfo.vendor} GPU` : 'GPU not detected')
            const vram = vramInfo.totalVRAMMB || 0
            const ram = systemRam.totalRAMMB || 0
            const total = vram + ram
            return (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>
                Detected: <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{gpuLabel}</span>
                {vram > 0 ? ` (${vram.toLocaleString()} MB VRAM)` : ' (VRAM unavailable)'}
                {' · '}{ram.toLocaleString()} MB system RAM
                {' · Total: '}<span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{total.toLocaleString()} MB</span>
                {' (VRAM + RAM)'}
              </div>
            )
          })()}
        </div>
      </div>


      <div className="settings-section">
        <div className="settings-section-title"><Server /> Engine settings</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingBottom: 6 }}>
          <SegmentedToggle
            label="Engine:"
            options={ENGINE_IDS.map(id => ({
              value: id,
              label: `${engineDef(id).label}${activeOverrides[id] > 0 ? ` (${activeOverrides[id]} active)` : ''}`
            }))}
            value={engineTab}
            onChange={v => setEngineTab(v as EngineId)}
          />
          <div className="settings-row-sub">
            The settings below belong to the selected engine only. API &amp; Network and Guardrails above apply to every engine.
          </div>
        </div>
      </div>

      {engineTab === 'llama.cpp' && (
      <>
      <div className="settings-section">
        <div className="settings-section-title"><Save /> KV Cache Checkpoints</div>
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div>
              <div className="settings-row-label">Store KV Cache Checkpoints</div>
              <div className="settings-row-sub">
                Save each Template's context to disk on Stop and restore it on the next Start, so switching
                back to a Template doesn't re-read the whole prompt from scratch. Never applied to Benchmarks,
                to keep their measurements fresh. Storage mode, folders and cleanup are under Settings →
                KV Cache Checkpoints.
              </div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={kvCacheCheckpoints.enabled} onChange={async (e) => {
                  const o = { ...kvCacheCheckpoints, enabled: e.target.checked }
                  setKvCacheCheckpoints(o)
                  try { await window.api.setKvCacheCheckpoints(o) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-title"><Server /> Parallel Inference</div>
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div>
              <div className="settings-row-label">Enable Parallel Sequences override</div>
              <div className="settings-row-sub">
                Forces <code>--parallel</code> / <code>-np</code> to the value(s) below at launch, regardless of what the template itself has set — sets the number of independent virtual slots ("users") for parallel agents.
              </div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={!!modelDefaults.parallelOverrideEnabled} onChange={async (e) => {
                  const d = { ...modelDefaults, parallelOverrideEnabled: e.target.checked }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>

          {modelDefaults.parallelOverrideEnabled && (() => {
            const mode: 'unified' | 'separate' = modelDefaults.parallelInferenceMode === 'separate' ? 'separate' : 'unified'
            const setMode = async (m: 'unified' | 'separate') => {
              const d = { ...modelDefaults, parallelInferenceMode: m }
              setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
            }
            const makeSlider = (label: string, field: 'parallelOverrideValue' | 'parallelOverrideValueDense' | 'parallelOverrideValueMoe', draftKey: string) => {
              const currentValue = (modelDefaults as any)[field] ?? 4
              const draft = (parallelValueDraft as any)?.[draftKey]
              const commitValue = async (raw: number) => {
                const clamped = Math.max(1, Math.round(raw))
                const d = { ...modelDefaults, [field]: clamped }
                setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                setParallelValueDraft((prev: any) => ({ ...(prev || {}), [draftKey]: null }))
              }
              return (
                <div key={field} style={{ width: '100%', marginTop: 6 }}>
                  {label && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4, fontWeight: 600 }}>{label}</div>}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="range" min={1} max={Math.max(64, currentValue)} step={1} value={currentValue} style={{ flex: 1 }}
                      onChange={(e) => commitValue(Number(e.target.value))} />
                    <input
                      type="text" inputMode="numeric" className="form-input" style={{ width: 70, textAlign: 'center' }}
                      value={draft ?? String(currentValue)}
                      onChange={(e) => setParallelValueDraft((prev: any) => ({ ...(prev || {}), [draftKey]: e.target.value.replace(/[^\d]/g, '') }))}
                      onBlur={() => {
                        const n = parseInt(draft ?? '', 10)
                        if (!isNaN(n)) commitValue(n)
                        else setParallelValueDraft((prev: any) => ({ ...(prev || {}), [draftKey]: null }))
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const n = parseInt(draft ?? '', 10)
                          if (!isNaN(n)) commitValue(n)
                          else setParallelValueDraft((prev: any) => ({ ...(prev || {}), [draftKey]: null }))
                          ;(e.target as HTMLInputElement).blur()
                        }
                      }}
                    />
                  </div>
                </div>
              )
            }
            return (
              <div style={{ width: '100%' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Parallel Inference overrides for Dense and MoE:</span>
                  <div className="segmented-toggle">
                    <button type="button" className={`segmented-toggle-btn ${mode === 'unified' ? 'active' : ''}`} onClick={() => setMode('unified')}>Unified</button>
                    <button type="button" className={`segmented-toggle-btn ${mode === 'separate' ? 'active' : ''}`} onClick={() => setMode('separate')}>Separate</button>
                  </div>
                </div>
                {mode === 'unified'
                  ? makeSlider('', 'parallelOverrideValue', 'unified')
                  : (
                    <>
                      {makeSlider('Dense models', 'parallelOverrideValueDense', 'dense')}
                      {makeSlider('MoE models', 'parallelOverrideValueMoe', 'moe')}
                    </>
                  )}
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                  {mode === 'unified'
                    ? <code>--parallel {modelDefaults.parallelOverrideValue ?? 4}</code>
                    : <><code>--parallel {modelDefaults.parallelOverrideValueDense ?? 4}</code> (Dense) · <code>--parallel {modelDefaults.parallelOverrideValueMoe ?? 4}</code> (MoE)</>}
                  {' '}— applied at launch for every template.
                </div>
              </div>
            )
          })()}
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-title"><Database /> Model Defaults</div>
        <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div>
              <div className="settings-row-label">Minimum AutoFit context length override</div>
              <div className="settings-row-sub">Guarantees a minimum context token ceiling during VRAM budgeting.</div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={modelDefaults.autoFitEnabled} onChange={async (e) => {
                  const d = { ...modelDefaults, autoFitEnabled: e.target.checked }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>
          {modelDefaults.autoFitEnabled && (
            <div style={{ width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Minimum AutoFit context length</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="form-input"
                  style={{ width: 110, textAlign: 'center' }}
                  value={formatWithSpaces(modelDefaults.autoFitContextLength)}
                  onChange={async (e) => {
                    const raw = parseSpacedNumber(e.target.value)
                    const clamped = Math.max(0, Math.min(2097152, raw))
                    const value = modelDefaults.autoFitUse2xIncrements ? snapToNearestPowerOfTwo(clamped) : clamped
                    const d = { ...modelDefaults, autoFitContextLength: value }
                    setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                  }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>tokens (0 – 2 097 152; 0 = no minimum, defers to the template's/model's own context)</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', marginLeft: 'auto', cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!modelDefaults.autoFitUse2xIncrements} onChange={async (e) => {
                    const use2x = e.target.checked
                    const d = {
                      ...modelDefaults,
                      autoFitUse2xIncrements: use2x,
                      // Snap the current value onto the ladder immediately so the
                      // slider and the number field agree the moment this is checked.
                      autoFitContextLength: use2x ? snapToNearestPowerOfTwo(modelDefaults.autoFitContextLength) : modelDefaults.autoFitContextLength
                    }
                    setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                  }} />
                  Use 2x increments
                </label>
              </div>
              {modelDefaults.autoFitUse2xIncrements ? (
                <input
                  type="range"
                  min={0}
                  max={CONTEXT_POWER_OF_TWO_STEPS.length - 1}
                  step={1}
                  value={indexOnLadder(modelDefaults.autoFitContextLength)}
                  style={{ width: '100%' }}
                  onChange={async (e) => {
                    const value = CONTEXT_POWER_OF_TWO_STEPS[Number(e.target.value)]
                    const d = { ...modelDefaults, autoFitContextLength: value }
                    setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                  }} />
              ) : (
                <input type="range" min={0} max={2097152} step={1024} value={modelDefaults.autoFitContextLength} style={{ width: '100%' }}
                  onChange={async (e) => {
                    const d = { ...modelDefaults, autoFitContextLength: Number(e.target.value) }
                    setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                  }} />
              )}
              {/* When on, every template's effective max context can be upscaled
                  via YaRN to reach this AutoFit floor even if the model's native
                  context is smaller — mirrors/drives the per-template "Automatic
                  YaRN scaling control" switch in CmdParamsEditor. */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginTop: 12 }}>
                <div>
                  <div className="settings-row-label" style={{ fontSize: 12 }}>Automatic YaRN scaling control override and upscale to AutoFit</div>
                  <div className="settings-row-sub" style={{ fontSize: 11 }}>
                    When a model's native context is below the Minimum AutoFit override above, automatically apply YaRN RoPE scaling to reach it, instead of capping at the model's native maximum.
                  </div>
                </div>
                <div className="toggle-wrap">
                  <label className="toggle">
                    <input type="checkbox" checked={!!modelDefaults.autoFitYarnAutoScale} onChange={async (e) => {
                      const d = { ...modelDefaults, autoFitYarnAutoScale: e.target.checked }
                      setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                    }} />
                    <span className="toggle-track"></span><span className="toggle-thumb"></span>
                  </label>
                </div>
              </div>
            </div>
          )}
          {/* New: "Enable Multimodal Projector automatically in new Template
              if mmproj was detected" — ON by default. This governs whether a
              brand-new template defaults mmproj ON when the model has one, or
              always starts OFF (saving VRAM/RAM for users who don't need
              vision) until manually enabled. Existing templates and manual
              toggles are unaffected either way. */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginTop: 8 }}>
            <div>
              <div className="settings-row-label">Enable Multimodal Projector automatically in new Template if mmproj was detected</div>
              <div className="settings-row-sub">
                Automatically manages your mmproj sidecars
              </div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={modelDefaults.autoEnableMmproj !== false} onChange={async (e) => {
                  const d = { ...modelDefaults, autoEnableMmproj: e.target.checked }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>
          {/* "Global offload mmproj to RAM" -- ON by default. Keeps the
              multimodal projector in RAM (--no-mmproj-offload) so faster
              GPU memory stays free for the model. Each Template can follow
              this or pin its own choice (Multimodal Projector -> Offload
              mmproj to RAM). */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginTop: 8 }}>
            <div>
              <div className="settings-row-label">Global offload mmproj to RAM</div>
              <div className="settings-row-sub">
                Preserve faster memory for the model
              </div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={modelDefaults.mmprojOffloadToRam !== false} onChange={async (e) => {
                  const d = { ...modelDefaults, mmprojOffloadToRam: e.target.checked }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>
          {/* New: "Recommended CPU Threads override" — controls what
              Template -> CPU Threads defaults to for new templates (normally
              50% of physical cores). Off by default; when on, defaults to
              50%. The slider steps in 5% increments; the text input accepts
              any %, but always gets snapped to the nearest whole-core-
              equivalent percentage on Enter/blur, so it can never resolve to
              a fractional core count. Existing templates whose --threads
              doesn't match the (possibly overridden) recommendation get the
              standard preset-diff highlighting + reset-to-default button. */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', marginTop: 8 }}>
            <div>
              <div className="settings-row-label">Recommended CPU Threads override</div>
              <div className="settings-row-sub">
                Overrides the default 50% of physical cores used to recommend Template → CPU Threads.
              </div>
            </div>
            <div className="toggle-wrap">
              <label className="toggle">
                <input type="checkbox" checked={!!modelDefaults.cpuThreadsOverrideEnabled} onChange={async (e) => {
                  const d = { ...modelDefaults, cpuThreadsOverrideEnabled: e.target.checked }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>
          {modelDefaults.cpuThreadsOverrideEnabled && (() => {
            const physicalCores = cpuInfo?.physicalCores || 8
            // Snap any % to the nearest one that corresponds to a WHOLE
            // number of cores for THIS machine — e.g. on a 6-core CPU, 50%
            // (3 cores exactly) stays 50%, but 45% (2.7 cores) snaps to
            // whichever of 33%/50% is closer to a whole core.
            const snapToWholeCore = (pct: number): number => {
              const clamped = Math.max(0, Math.min(100, pct))
              const cores = Math.max(1, Math.min(physicalCores, Math.round((clamped / 100) * physicalCores)))
              return Math.round((cores / physicalCores) * 100)
            }
            const commitPercent = async (rawPct: number) => {
              const snapped = snapToWholeCore(rawPct)
              const d = { ...modelDefaults, cpuThreadsOverridePercent: snapped }
              setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
              setCpuThreadsPercentDraft(null)
            }
            const currentPercent = modelDefaults.cpuThreadsOverridePercent ?? 50
            const currentCores = Math.max(1, Math.round((currentPercent / 100) * physicalCores))
            return (
              <div style={{ width: '100%', marginTop: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={currentPercent}
                    style={{ flex: 1 }}
                    onChange={(e) => commitPercent(Number(e.target.value))}
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    className="form-input"
                    style={{ width: 70, textAlign: 'center' }}
                    value={cpuThreadsPercentDraft ?? String(currentPercent)}
                    onChange={(e) => setCpuThreadsPercentDraft(e.target.value.replace(/[^\d]/g, ''))}
                    onBlur={() => {
                      const n = parseInt(cpuThreadsPercentDraft ?? '', 10)
                      if (!isNaN(n)) commitPercent(n)
                      else setCpuThreadsPercentDraft(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const n = parseInt(cpuThreadsPercentDraft ?? '', 10)
                        if (!isNaN(n)) commitPercent(n)
                        else setCpuThreadsPercentDraft(null)
                        ;(e.target as HTMLInputElement).blur()
                      }
                    }}
                  />
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>%</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                  {currentPercent}% of {physicalCores} physical cores = <strong>{currentCores}</strong> recommended thread{currentCores === 1 ? '' : 's'} for new templates.
                </div>
              </div>
            )
          })()}
          <div style={{ width: '100%', marginTop: 12 }}>
            <div className="settings-row-label" style={{ marginBottom: 4 }}>Strategy for MoE offloading calculations</div>
            <div className="settings-row-sub" style={{ marginBottom: 8 }}>
              "Offload GPU Layers" leaves layer placement to llama.cpp's own MoE-aware auto-split heuristic. "MAX GPU Layers and Force MoE Weights onto CPU" (default) keeps all non-expert layers resident on GPU and only forces as many MoE/expert weight blocks onto CPU RAM as needed to fit the desired context — the more precise, usually faster option. The live recommendation panel computes exactly how many layers to force onto CPU to reach the requested context.
            </div>
            <div className="mmproj-mode-toggle" style={{ display: 'inline-flex' }}>
              <button
                type="button"
                className={`mmproj-mode-btn ${(modelDefaults.moeOffloadStrategy || 'offload') === 'offload' ? 'active' : ''}`}
                onClick={async () => {
                  const d = { ...modelDefaults, moeOffloadStrategy: 'offload' as const }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }}
              >Offload GPU Layers</button>
              <button
                type="button"
                className={`mmproj-mode-btn ${modelDefaults.moeOffloadStrategy === 'max' ? 'active' : ''}`}
                onClick={async () => {
                  const d = { ...modelDefaults, moeOffloadStrategy: 'max' as const }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }}
              >MAX GPU Layers and Force MoE Weights onto CPU</button>
            </div>
          </div>
        </div>
      </div>

      </>
      )}
      {engineTab !== 'llama.cpp' && engineTab !== 'strata' && (
        engineDef(engineTab).card
          ? <CardOverridesPanel card={engineDef(engineTab).card!} />
          : <div className="text-muted text-sm">{engineDef(engineTab).label} has no global overrides.</div>
      )}
      {engineTab === 'strata' && (
        <div className="settings-section">
          <div className="settings-section-title"><Server /> Parallel Requests</div>
          <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <div>
                <div className="settings-row-label">Override --parallel for every Strata Template</div>
                <div className="settings-row-sub">
                  Strata decodes one request at a time by default (1). Each extra slot takes VRAM from the expert cache, so speed drops as slots are added. XLM Studio sets no limit; each model's engine uses its own maximum and says so when it starts.
                </div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle">
                  <input type="checkbox" checked={strataParallel !== null} onChange={e => saveStrataParallel(e.target.checked ? 2 : null)} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>
            {strataParallel !== null && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="range" min={1} max={Math.max(64, strataParallel)} step={1} value={strataParallel}
                  onChange={e => saveStrataParallel(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
                <input
                  type="number" min={1} step={1} className="form-input" style={{ width: 70, textAlign: 'center' }}
                  value={strataParallelDraft ?? String(strataParallel)}
                  onChange={e => {
                    setStrataParallelDraft(e.target.value)
                    const n = Math.floor(Number(e.target.value))
                    if (e.target.value !== '' && Number.isFinite(n) && n >= 1) saveStrataParallel(n)
                  }}
                  onBlur={() => setStrataParallelDraft(null)}
                />
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  )
}
