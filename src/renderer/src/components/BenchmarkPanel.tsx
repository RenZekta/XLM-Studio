import React, { useEffect, useRef, useState } from 'react'
import { Plus, X, Loader2, Gauge, PanelRightClose, Check, AlertTriangle } from 'lucide-react'
import type { BenchmarkRunResult, Template } from '../../../shared/types'
import { BENCHMARK_PROMPT_COUNT_MAX, BENCHMARK_PROMPT_TOKENS_MAX, DEFAULT_BENCHMARK_PROMPTS, clampPromptTokens } from '../../../shared/benchmarkPrompt'
import { useStore } from '../store/useStore'
import BenchmarkTable from './BenchmarkTable'
import BenchmarkExport from './BenchmarkExport'

interface Props {
  template: Template
  // Custom Benchmark asks what to send first; Benchmark runs the usual three prompts at once.
  custom: boolean
  onClose: () => void
}

function BenchmarkRun({ template, custom, onClose }: Props) {
  const collapsed = useStore(s => s.benchmarkCollapsed)
  const setCollapsed = useStore(s => s.setBenchmarkCollapsed)
  const setRunning = useStore(s => s.setBenchmarkRunning)
  const name = useStore(s => s.cards.find(c => c.template.id === template.id)?.template.name) ?? template.name
  const [phase, setPhase] = useState<'form' | 'running' | 'done'>(custom ? 'form' : 'running')
  const [prompts, setPrompts] = useState<string[]>([...DEFAULT_BENCHMARK_PROMPTS])
  const [tokensText, setTokensText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [result, setResult] = useState<BenchmarkRunResult | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const started = useRef(false)

  const tokens = clampPromptTokens(tokensText)
  const generated = tokensText.trim() !== '' && tokens !== null

  async function run(opts?: { prompts?: string[]; promptTokens?: number }) {
    setPhase('running')
    setCancelling(false)
    setResult(null)
    try {
      setResult(await window.api.runBenchmark(template.id, opts))
    } catch (err: any) {
      setResult({ success: false, error: err?.message || String(err) })
    }
    setPhase('done')
  }

  useEffect(() => { setRunning(phase === 'running') }, [phase])

  // The plain Benchmark starts as soon as the window opens.
  useEffect(() => {
    if (!custom && !started.current) { started.current = true; void run() }
  }, [])

  function start() {
    if (tokensText.trim() !== '' && tokens === null) { setFormError(`The size must be a number from 1 to ${BENCHMARK_PROMPT_TOKENS_MAX}.`); return }
    if (generated) { setFormError(null); void run({ prompts: prompts.map(() => ''), promptTokens: tokens! }); return }
    const typed = prompts.map(p => p.trim()).filter(Boolean)
    if (typed.length === 0) { setFormError('Write at least one prompt, or give a size for generated ones.'); return }
    setFormError(null)
    void run({ prompts: typed })
  }

  const rows = result?.results ?? []

  // Stops the run; the model it started is stopped and what ran before is started again.
  async function cancel() {
    setCancelling(true)
    await window.api.cancelBenchmark()
  }

  const failed = phase === 'done' && !!result && !result.success && !result.cancelled
  const status = phase === 'running' ? <Loader2 size={15} className="spin" />
    : failed ? <AlertTriangle size={15} className="text-warning" />
    : phase === 'done' ? <Check size={15} className="text-success" /> : <Gauge size={15} />

  if (collapsed) {
    return (
      <button type="button" className="bench-rail" onClick={() => setCollapsed(false)} title={`Show the benchmark of ${name}`}>
        {status}
        <span>Benchmark</span>
      </button>
    )
  }

  return (
    <aside className="bench-dock" aria-label={`Benchmark of ${name}`}>
      <div className="bench-head">
        {status}
        <h2 title={name}>{custom ? 'Custom Benchmark' : 'Benchmark'}: {name}</h2>
        <button type="button" className="btn btn-ghost btn-icon" onClick={() => setCollapsed(true)} title="Collapse to the side">
          <PanelRightClose size={15} />
        </button>
        <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} disabled={phase === 'running'} title={phase === 'running' ? 'Cancel the run to close' : 'Close'}>
          <X size={15} />
        </button>
      </div>
        <div className="bench-body">
          {phase === 'form' && (
            <>
              <p className="form-hint" style={{ marginBottom: 12 }}>
                Each box is one prompt, sent in order to a freshly started server. The first run is cold, the others warm.
                Any model using this Template's port is stopped for the run and started again after it.
              </p>
              <div className="flex flex-col gap-2">
                {prompts.map((p, i) => (
                  <div key={i} className="flex gap-2 items-start">
                    <textarea
                      className="form-textarea"
                      rows={2}
                      style={{ flex: 1, opacity: generated ? 0.5 : 1 }}
                      value={p}
                      disabled={generated}
                      placeholder={`Prompt ${i + 1}`}
                      onChange={e => setPrompts(prompts.map((x, j) => (j === i ? e.target.value : x)))}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      title="Delete this prompt"
                      disabled={prompts.length <= 1}
                      onClick={() => setPrompts(prompts.filter((_, j) => j !== i))}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 8 }}
                disabled={prompts.length >= BENCHMARK_PROMPT_COUNT_MAX}
                onClick={() => setPrompts([...prompts, ''])}
              >
                <Plus size={13} /> Add a prompt
              </button>
              <div className="form-group" style={{ marginTop: 18 }}>
                <label className="form-label">Generated prompt size (tokens)</label>
                <input
                  className="form-input"
                  type="number"
                  min={1}
                  max={BENCHMARK_PROMPT_TOKENS_MAX}
                  placeholder="Leave empty to send the text above"
                  value={tokensText}
                  onChange={e => setTokensText(e.target.value)}
                />
                <p className="form-hint">
                  With a size, the text above is not used: the built-in generator writes one prompt of about that many tokens
                  for each box (all different, so none comes from the cache) and the reply is capped at 128 tokens.
                  Use it to see how reading speed holds up as the input grows.
                </p>
              </div>
              {formError && <div className="form-hint" style={{ color: 'var(--danger, #d9534f)' }}>{formError}</div>}
            </>
          )}
          {phase === 'running' && (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '20px 0' }}>
              <Loader2 size={18} className="spin" style={{ flexShrink: 0, marginTop: 1 }} />
              <div>
                <div style={{ lineHeight: '20px' }}>{cancelling ? 'Cancelling...' : 'Running the benchmark...'}</div>
                <div className="form-hint">
                  {cancelling
                    ? 'Stopping the benchmark and starting again what was running before. Nothing is saved.'
                    : 'Starting the model fresh and sending the prompts. A large model can take a few minutes to load. Anything else you run meanwhile shares the hardware and changes the numbers.'}
                </div>
              </div>
            </div>
          )}
          {phase === 'done' && result && (
            <>
              {(!result.success || result.error) && !result.cancelled && (
                <div className="form-hint" style={{ color: 'var(--danger, #d9534f)', marginBottom: 10 }}>{result.error}</div>
              )}
              {result.cancelled && <p className="form-hint">Cancelled. Nothing was saved.</p>}
              {rows.length > 0 && !result.cancelled && <BenchmarkTable results={rows} />}
              {rows.length > 0 && !result.cancelled && <BenchmarkExport results={rows} template={template.name} ranAt={Date.now()} conditions={result.measurementConditions} error={result.error} />}
              {result.measurementConditions && !result.cancelled && <p className="form-hint" style={{ marginTop: 10 }}>{result.measurementConditions}</p>}
              {result.callerRestartNote && <p className="form-hint">{result.callerRestartNote}</p>}
              {!result.cancelled && result.success && <p className="form-hint">The run is saved in this Template's benchmark history.</p>}
            </>
          )}
        </div>
      {(phase !== 'done' || result) && (
        <div className="bench-foot">
          {phase === 'form' && <button type="button" className="btn btn-primary" onClick={start}>Run benchmark</button>}
          {phase === 'done' && (
            <button type="button" className="btn btn-secondary" onClick={() => (custom ? setPhase('form') : void run())}>{custom ? 'Change and run again' : 'Run again'}</button>
          )}
          {phase === 'running' && <button type="button" className="btn btn-secondary" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling...' : 'Cancel'}</button>}
        </div>
      )}
    </aside>
  )
}

export default function BenchmarkPanel() {
  const open = useStore(s => s.benchmark)
  const close = useStore(s => s.closeBenchmark)
  // A new request starts from a clean panel.
  return open ? <BenchmarkRun key={open.seq} template={open.template} custom={open.custom} onClose={close} /> : null
}
