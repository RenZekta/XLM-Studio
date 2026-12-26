import React from 'react'
import { Banner, ParamRow } from './paramParts'
import type { CardTone } from '../../../shared/cardLogic'

export interface ContextCheck {
  key: string
  label: string
  title?: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}

export interface ContextNote { text: React.ReactNode; tone?: CardTone }

// The context size row of every engine: the slider, its switches inside the row, and what there is to say about the
// chosen size in a banner under it.
export default function ContextRow({ label, description, arg, changed, onReset, resetDisabled, checks, notes, children }: {
  label: string
  description?: string
  arg: string
  changed: boolean
  onReset?: () => void
  resetDisabled?: boolean
  checks: ContextCheck[]
  notes: ContextNote[]
  children: React.ReactNode
}) {
  return (
    <>
      <ParamRow label={label} description={description} arg={arg} hybrid changed={changed} onReset={onReset} resetDisabled={resetDisabled}>
        {children}
        {checks.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginTop: 6 }}>
            {checks.map(c => (
              <label key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-muted)', cursor: c.disabled ? 'not-allowed' : 'pointer' }} title={c.title}>
                <input type="checkbox" checked={c.checked} disabled={c.disabled} onChange={e => c.onChange(e.target.checked)} />
                {c.label}
              </label>
            ))}
          </div>
        )}
      </ParamRow>
      {notes.map((n, i) => <Banner key={i} tone={n.tone}>{n.text}</Banner>)}
    </>
  )
}
