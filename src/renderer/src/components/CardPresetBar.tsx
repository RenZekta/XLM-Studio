import React from 'react'
import { Zap } from 'lucide-react'
import type { CardPreset } from '../../../shared/cardLogic'
import SegmentedToggle from './SegmentedToggle'

const ROLE_ORDER = ['auto', 'quick', 'manual']

// "FULL AUTO" stacks on two lines to save width.
const labelOf = (name: string) => /^[A-Z]+ [A-Z]+$/.test(name) ? name.replace(' ', '\n') : name

// The presets a card gives the three roles (FULL AUTO, Quick, Manual), in that order.
export function rolePresets(presets: CardPreset[]): CardPreset[] {
  return ROLE_ORDER.map(r => presets.find(p => p.role === r)).filter((p): p is CardPreset => !!p)
}

// The three-way "Settings:" toggle of the presets that have a role.
export function PresetRoleToggle({ presets, active, disabled, onApply }: {
  presets: CardPreset[]
  active?: string
  disabled?: boolean
  onApply: (preset: CardPreset) => void
}) {
  const roles = rolePresets(presets)
  if (roles.length === 0) return null
  return (
    <SegmentedToggle
      label="Settings:"
      options={roles.map(p => ({ value: p.id, label: labelOf(p.name), ...(p.role === 'auto' ? { icon: null as any } : {}) }))}
      value={active ?? ''}
      onChange={v => { const p = roles.find(r => r.id === v); if (p) onApply(p) }}
      disabled={disabled}
    />
  )
}

// The presets of an engine card, above its parameters: the three-way toggle for the ones with a role,
// buttons for the rest.
export default function CardPresetBar({ presets, active, disabled, onApply }: {
  presets: CardPreset[]
  active?: string
  disabled?: boolean
  onApply: (preset: CardPreset) => void
}) {
  const buttons = presets.filter(p => !p.role)
  return (
    <>
      <PresetRoleToggle presets={presets} active={active} disabled={disabled} onApply={onApply} />
      {buttons.length > 0 && (
        <div className="preset-toggle-row">
          <span className="preset-toggle-label">Presets:</span>
          {buttons.map(p => (
            <button
              key={p.id} type="button" className={`preset-btn quick${active === p.id ? ' active' : ''}`}
              onClick={() => onApply(p)} disabled={disabled} title={p.description}
              style={active === p.id ? { borderColor: 'var(--accent)' } : undefined}
            >
              <Zap size={12} /> {p.name}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
