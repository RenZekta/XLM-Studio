import React, { useEffect, useState } from 'react'
import { PauseCircle } from 'lucide-react'
import type { ReverseProxyStatus } from '../../../shared/reverseProxy'

// Shown while requests are held: by a `wait`, or behind a model that still has its turn.
export default function QueueBanner() {
  const [status, setStatus] = useState<ReverseProxyStatus | null>(null)

  useEffect(() => {
    const load = () => window.api?.getReverseProxy?.().then(setStatus).catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  const wait = status?.queue.waiting
  const behind = status?.queue.queued ? status.queue.blockedBy : null
  if (!status || !wait && !behind) return null
  const waiting = status.queue.queued === 1 ? '1 request is' : `${status.queue.queued} requests are`

  return (
    <div role="status" style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', top: 8, zIndex: 9000, width: 'max-content', maxWidth: 'calc(100% - 24px)', display: 'flex', gap: 10, alignItems: 'center', padding: '6px 8px 6px 12px', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--warning)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-md)', fontSize: 12 }}>
      <PauseCircle size={15} style={{ color: 'var(--warning)', flexShrink: 0 }} />
      <span>
        {wait ? <>
          Model queue paused{wait.soleRun ? ' (sole run)' : ''} until {new Date(wait.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
          {status.queue.queued > 0 && ` ${waiting} waiting.`}
        </> : `${waiting} waiting for "${behind}" to finish.`}
      </span>
      <button className="btn btn-secondary" onClick={() => (wait ? window.api.releaseQueueWait() : window.api.skipQueueTurn()).then(setStatus)}>
        {wait ? 'Resume' : 'Switch now'}
      </button>
    </div>
  )
}
