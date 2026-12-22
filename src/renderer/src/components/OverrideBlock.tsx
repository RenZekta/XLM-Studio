import { Gauge } from 'lucide-react'
import { interpolate } from '../../../shared/cardExpr'
import type { BlockEnv } from './CardBlocks'

// A per-Template setting the app itself reads, drawn as a switch or a choice (see `override` in docs/engine-cards.md).
export function OverrideBlock({ block: b, params, args, ctx, disabled, commit }: BlockEnv) {
  const key = b.key
  if (!key) return null
  const off = b.off ?? false
  const on = b.on ?? true
  const current = args[key] ?? b.initial ?? (b.control === 'choice' ? b.choices?.[0]?.value : off)
  const set = (value: unknown): void => {
    const next: Record<string, unknown> = { ...args, [key]: value }
    // A dropped parameter goes under every name it can be stored by.
    for (const arg of b.drops ?? []) {
      const p = params.get(arg)
      for (const name of [arg, p?.short, ...(p?.aliases ?? [])]) if (name) delete next[name]
    }
    commit(next)
  }
  const text = b.texts?.[String(current)]
  return (
    <div className="spec-widget">
      <div className="mmproj-widget-title"><Gauge size={15} /> {b.label}</div>
      {b.note && <div className="mmproj-widget-arg">{b.note}</div>}
      <div className="mmproj-widget-row">
        <span className="mmproj-widget-label">{b.row ?? b.label}</span>
        {b.control === 'choice' ? (
          <div className="theme-segmented">
            {(b.choices ?? []).map(c => (
              <button key={c.value} type="button" className={`theme-segmented-btn ${current === c.value ? 'active' : ''}`} onClick={() => set(c.value)} disabled={disabled}>
                {c.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="toggle-wrap">
            <label className="toggle" style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
              <input type="checkbox" checked={current === on} onChange={e => set(e.target.checked ? on : off)} disabled={disabled} />
              <span className="toggle-track"></span><span className="toggle-thumb"></span>
            </label>
          </div>
        )}
      </div>
      {text && <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 4 }}>{interpolate(text, ctx)}</div>}
    </div>
  )
}
