import React, { useEffect, useState } from 'react'
import { PauseCircle } from 'lucide-react'
import type { ReverseProxyStatus } from '../../../shared/reverseProxy'

// Shown while a `wait` stalls the reverse proxy's queue, so a model that does not load is explained.
export default function QueueBanner() {
  const [status, setStatus] = useState<ReverseProxyStatus | null>(null)

  useEffect(() => {
    const load = () => window.api?.getReverseProxy?.().then(setStatus).catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  const wait = status?.queue.waiting
  if (!status || !wait) return null

  return (
    <div role="status" style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', top: 8, zIndex: 9000, width: 'max-content', maxWidth: 'calc(100% - 24px)', display: 'flex', gap: 10, alignItems: 'center', padding: '6px 8px 6px 12px', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--warning)', borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-md)', fontSize: 12 }}>
      <PauseCircle size={15} style={{ color: 'var(--warning)', flexShrink: 0 }} />
      <span>
        Model queue paused{wait.soleRun ? ' (sole run)' : ''} until {new Date(wait.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
        {status.queue.queued > 0 && ` ${status.queue.queued} ${status.queue.queued === 1 ? 'request is' : 'requests are'} waiting.`}
      </span>
      <button className="btn btn-secondary" onClick={() => window.api.releaseQueueWait().then(setStatus)}>Resume</button>
    </div>
  )
}
