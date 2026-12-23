import React, { useEffect } from 'react'
import { FolderOpen, Gauge, Sparkles } from 'lucide-react'
import { useStore } from '../store/useStore'
import SelectMenu from './SelectMenu'
import { Banner } from './paramParts'
import {
  applySpeculationMethod, drafterList, drafterPathKey, drafterSlots, speculationActive, speculationMethods
} from '../../../shared/cardRules'
import type { BlockEnv } from './CardBlocks'

// The model the drafter files were last filled in for.
const APPLIED_FOR = '__spec_auto_for'

// The speculative decoding block of an engine whose drafters take part together and may each come
// from a file. Files found beside the model are filled in once per model, until the user chooses.
export function DrafterSpeculation({ block: b, card, params, args, ctx, disabled, commit, argsRef, templateId, renderField }: BlockEnv) {
  const detectedSpeculation = useStore(s => s.detectedSpeculation)
  const setDetectedSpeculation = useStore(s => s.setDetectedSpeculation)
  const markSpeculationApplied = useStore(s => s.markSpeculationApplied)
  const modelPath = ctx.model?.path ?? ''
  const hasMtp = !!ctx.model?.hasMtp
  const arg = b.arg!
  const files = b.files!

  useEffect(() => {
    if (!modelPath || disabled) return
    window.api?.detectSpeculation?.(modelPath, hasMtp).then(res => {
      if (res) setDetectedSpeculation(modelPath, res)
    }).catch(() => {})
  }, [modelPath, disabled, hasMtp, setDetectedSpeculation])

  const candidates = (modelPath ? detectedSpeculation[modelPath]?.candidates : undefined) ?? []
  const sidecars = candidates.flatMap(c => {
    const file = files.find(f => f.detect === c.method && !!c.name?.toLowerCase().includes(f.id))
    return file && c.path ? [{ file, path: c.path, name: c.name! }] : []
  })
  const found = files.flatMap(f => sidecars.find(s => s.file === f) ?? [])

  // Deferred a tick so the editor's own effects of this flush do not undo it.
  useEffect(() => {
    if (!modelPath || disabled || !detectedSpeculation[modelPath]) return
    const timer = setTimeout(() => {
      const cur = argsRef?.current ?? args
      const appliedFor = cur[APPLIED_FOR]
      if (cur['__spec_manual'] === true || appliedFor === modelPath) return
      if (appliedFor === undefined && (cur[arg] !== undefined || found.length === 0)) return
      const next: Record<string, unknown> = { ...cur }
      // Files filled in for another model do not fit this one.
      if (appliedFor !== undefined) {
        delete next[arg]
        delete next[APPLIED_FOR]
        for (const f of files) delete next[drafterPathKey(f.id)]
      }
      if (found.length > 0) {
        for (const s of found) next[drafterPathKey(s.file.id)] = s.path
        next[arg] = drafterList(b, found.map(s => s.file.id), next)
        next[APPLIED_FOR] = modelPath
      }
      commit(next, { silent: true })
    }, 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelPath, disabled, detectedSpeculation, args])

  const methods = speculationMethods(b, ctx)
  const active = speculationActive(b, params, args, ctx)
  const chosen = methods.find(m => m.id === active)
  const slots = drafterSlots(b, args)

  const choose = (next: Record<string, unknown>): void => {
    commit({ ...next, __spec_manual: true })
    if (templateId) markSpeculationApplied(templateId, true)
  }
  // Uses a drafter, from `path` or the engine's own when empty, next to the ones already in use.
  const use = (id: string, path: string): void => {
    const next: Record<string, unknown> = { ...args, [drafterPathKey(id)]: path }
    if (!path) delete next[drafterPathKey(id)]
    next[arg] = drafterList(b, [...slots.keys(), id], next)
    choose(next)
  }
  const pathShown = (id: string): string => {
    const typed = String(args[drafterPathKey(id)] ?? '')
    const sent = slots.get(id) ?? ''
    return typed.includes(',') || (sent && typed.trim() === sent) ? typed : sent
  }

  const applied = found.length > 0 && found.every(s => slots.get(s.file.id) === s.path)
  const embedded = hasMtp ? files.find(f => f.detect === 'draft-model') : undefined
  const sources = [
    ...(embedded ? [{ file: embedded, path: '', name: '(embedded)' }] : []),
    ...sidecars
  ]
  const description = chosen?.description ?? (!active ? b.offDescription : undefined)

  return (
    <div className="spec-widget">
      <div className="mmproj-widget-title"><Sparkles size={15} /> {b.label ?? 'Speculative Decoding'}</div>
      <div className="mmproj-widget-arg">{arg} · Accelerate generation using draft tokens</div>
      <div className="spec-widget-row">
        <span className="mmproj-widget-label">Method</span>
        <SelectMenu
          variant="compact" style={{ width: 240, maxWidth: '100%' }} value={active ?? ''} disabled={disabled}
          options={[{ value: '', label: b.offLabel || 'Off' }, ...methods.map(m => ({ value: m.id, label: m.label }))]}
          onChange={v => choose(applySpeculationMethod(card, b, v || null, args, ctx))}
        />
      </div>
      {description && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>{description}</div>}
      {!active && args[arg] !== undefined && args[arg] !== '' && (
        <Banner tone="muted">The speculation parameters are set by hand and match none of the methods above.</Banner>
      )}
      {applied && (
        <div className="spec-detected-info"><Gauge size={12} /> Auto-detected: {found.map(s => s.name).join(' + ')}{args[APPLIED_FOR] === modelPath && !args['__spec_manual'] ? ' (applied automatically)' : ''}</div>
      )}
      {sources.length > 1 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>All detected speculative decoding sources for this model:</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {sources.map(s => (
              <button
                type="button" key={s.path || 'embedded'} disabled={disabled}
                className={`spec-candidate-btn ${slots.get(s.file.id) === s.path ? 'active' : ''}`}
                onClick={() => use(s.file.id, s.path)}
              >
                <span className="spec-candidate-tier">{s.file.id === 'mtp' ? 'MTP' : 'DFlash'}</span>
                <span className="spec-candidate-file">{s.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {files.filter(f => slots.has(f.id)).map(f => (
        <React.Fragment key={f.id}>
          <div className="spec-widget-row" style={{ marginTop: 8 }}>
            <span className="mmproj-widget-label">{f.label}</span>
            <input
              type="text" className="cmd-input mono" style={{ flex: 1, fontSize: 12 }}
              value={pathShown(f.id)} placeholder={f.placeholder} disabled={disabled}
              onChange={e => use(f.id, e.target.value)}
            />
            <button type="button" className="btn btn-ghost btn-icon" title="Browse" disabled={disabled} onClick={async () => {
              const picked = await window.api?.pickAnyFile?.()
              if (picked) use(f.id, picked)
            }}>
              <FolderOpen size={14} />
            </button>
          </div>
          {pathShown(f.id).includes(',') && (
            <div style={{ fontSize: 11, color: 'var(--warning)', marginTop: 4 }}>{card.label} reads a comma as a list separator. Rename the file or folder.</div>
          )}
        </React.Fragment>
      ))}
      {(chosen?.fields ?? []).map(a => { const p = params.get(a); return p ? <React.Fragment key={a}>{renderField(p)}</React.Fragment> : null })}
    </div>
  )
}
