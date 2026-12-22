import React, { useState } from 'react'
import { ChevronDown } from 'lucide-react'

// A heading that opens and closes the group of settings under it. Uses the look of the
// Installed Engines list (collapsible-section in global.css); closed unless told otherwise.
export default function CollapsibleGroup({ icon, title, summary, defaultOpen = false, children }: {
  icon?: React.ReactNode
  title: string
  // Small text beside the title (a count, say).
  summary?: string
  defaultOpen?: boolean
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="collapsible-section" style={{ width: '100%', marginBottom: 12 }}>
      <button type="button" className="collapsible-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        {icon}
        <span>{title}</span>
        {summary && <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>{summary}</span>}
        <ChevronDown size={14} style={{ marginLeft: 'auto', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 180ms' }} />
      </button>
      {open && <div className="collapsible-body">{children}</div>}
    </div>
  )
}
