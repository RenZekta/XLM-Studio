import React, { useEffect, useState } from 'react'
import { AlertCircle, X } from 'lucide-react'

const SHOWN_MS = 10_000

// The reverse proxy's warnings, such as a fallback to the Main Template.
export default function ProxyNotice() {
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => { window.api?.onProxyNotice?.(data => setMessage(data.message)) }, [])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(null), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [message])
  if (!message) return null

  return (
    <div role="status" style={{ position: 'fixed', right: 16, bottom: 72, zIndex: 9000, maxWidth: 420, display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--warning)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-md)', fontSize: 12, lineHeight: 1.5 }}>
      <AlertCircle size={15} style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 1 }} />
      <span style={{ overflowWrap: 'anywhere' }}>{message}</span>
      <button className="btn btn-ghost btn-icon" aria-label="Dismiss" onClick={() => setMessage(null)}><X size={13} /></button>
    </div>
  )
}
