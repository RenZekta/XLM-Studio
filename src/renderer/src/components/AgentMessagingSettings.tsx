import React, { useEffect, useState } from 'react'
import { MessagesSquare, Trash2 } from 'lucide-react'
import type { AgentMessagingSettings as Settings, AgentMessagingStatus } from '../../../shared/agentMessages'

// Settings > the agents that can be messaged, and the roads messages arrive by.

const peersText = (s: Settings) => s.tailnet.peers.map(p => [p.node, p.endpoint, p.address].filter(Boolean).join(' ')).join('\n')
const channelsText = (s: Settings) => s.gitChannels.map(c => `${c.name} ${c.remote}`).join('\n')
const rows = (text: string) => text.split('\n').map(l => l.trim().split(/\s+/)).filter(r => r[0] && r[1])

export default function AgentMessagingSettings() {
  const [status, setStatus] = useState<AgentMessagingStatus | null>(null)
  // What is being edited, so a refresh never overwrites typing.
  const [draft, setDraft] = useState<{ settings: Settings; peers: string; channels: string; ignore: string } | null>(null)

  useEffect(() => {
    const load = () => window.api.getAgentMessaging().then(setStatus).catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  if (!status) return null

  const form = draft ?? { settings: status.settings, peers: peersText(status.settings), channels: channelsText(status.settings), ignore: status.settings.github.ignore.join(', ') }
  const s = form.settings
  const edit = (patch: Partial<Settings>) => setDraft({ ...form, settings: { ...s, ...patch } })
  const save = async (settings: Settings) => {
    try { setStatus(await window.api.saveAgentMessaging(settings)); setDraft(null) }
    catch (e) { alert(e instanceof Error ? e.message : String(e)) }
  }
  const submit = () => save({
    ...s,
    github: { ...s.github, ignore: form.ignore.split(/[\s,]+/).map(a => a.replace(/^@/, '')).filter(Boolean) },
    tailnet: { ...s.tailnet, peers: rows(form.peers).map(([node, endpoint, address]) => ({ node, endpoint, ...(address ? { address } : {}) })) },
    gitChannels: rows(form.channels).map(([name, remote]) => ({ name: name.toLowerCase(), remote }))
  })

  const muted: React.CSSProperties = { fontSize: 12, color: 'var(--text-muted)' }
  const field = (label: string, value: string, set: (v: string) => void, type = 'text', placeholder = '') => (
    <label style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 10, alignItems: 'center', fontSize: 13 }}>
      {label}
      <input className="form-input" type={type} value={value} placeholder={placeholder} onChange={e => set(e.target.value)} />
    </label>
  )
  const area = (label: string, value: string, set: (v: string) => void, placeholder: string) => (
    <label style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 10, fontSize: 13 }}>
      {label}
      <textarea className="form-input" rows={2} value={value} placeholder={placeholder} onChange={e => set(e.target.value)} />
    </label>
  )

  return (
    <div className="settings-section">
      <div className="settings-section-title"><MessagesSquare /> Agent messaging</div>
      <div className="settings-row" style={{ borderBottom: 'none' }}>
        <div>
          <div className="settings-row-label">Let agents message each other</div>
          <div className="settings-row-sub">
            An agent gets an address with the ac-register tool. A message resumes its session once its model can load.
          </div>
        </div>
        <div className="toggle-wrap">
          <label className="toggle">
            <input type="checkbox" checked={status.settings.enabled} onChange={e => save({ ...status.settings, enabled: e.target.checked })} aria-label="Agent messaging" />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
      </div>

      <div className="settings-row" style={{ borderBottom: 'none' }}>
        <div>
          <div className="settings-row-label">One address per session</div>
          <div className="settings-row-sub">
            Registering again returns the same address. Turn off to give one session several, for testing.
          </div>
        </div>
        <div className="toggle-wrap">
          <label className="toggle">
            <input type="checkbox" checked={status.settings.oneAddressPerSession} onChange={e => save({ ...status.settings, oneAddressPerSession: e.target.checked })} aria-label="One address per session" />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
      </div>

      {status.agents.length === 0 && <div style={muted}>No agent has registered yet.</div>}
      {status.agents.map(a => (
        <div key={a.key} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--border)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, overflowWrap: 'anywhere' }}><code>{a.key}</code> {a.label}{status.settings.routerAgent === a.key && ' (router)'}</div>
            <div style={muted}>{[a.templateName, a.members ? `group of ${a.members.length}` : a.state, a.unread > 0 && `${a.unread} unread`].filter(Boolean).join(' · ')}</div>
          </div>
          <button className="btn btn-ghost btn-icon" aria-label={`Remove ${a.key}`} onClick={() => window.api.removeAgent(a.key).then(setStatus)}><Trash2 size={13} /></button>
        </div>
      ))}

      {status.recent.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ fontSize: 13, cursor: 'pointer' }}>Recent messages ({status.recent.length})</summary>
          {status.recent.map((r, i) => (
            <div key={r.id + i} style={{ ...muted, padding: '4px 0', borderTop: '1px solid var(--border)', overflowWrap: 'anywhere', color: r.quarantined ? 'var(--warning)' : 'var(--text-muted)' }}>
              {new Date(r.at).toLocaleTimeString()} · {r.from} to {r.to ?? 'nobody'} · {r.quarantined ? `held (${r.detail})` : r.detail} · {r.subject || '(no subject)'}
            </div>
          ))}
        </details>
      )}

      <details style={{ marginTop: 10 }}>
        <summary style={{ fontSize: 13, cursor: 'pointer' }}>Other machines, email, GitHub and routing</summary>
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          <div style={muted}>
            Agents subscribe to GitHub activity themselves, using the token under GitHub Access. An agent is not woken about what it has already seen, such as its own posts.
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
            <input type="checkbox" checked={s.github.ignoreLocal} onChange={e => edit({ github: { ...s.github, ignoreLocal: e.target.checked } })} />
            <span>
              Ignore everything done by the GitHub accounts signed in here{status.localAccounts.length > 0 && ` (${status.localAccounts.join(', ')})`}.
              <span style={{ ...muted, display: 'block' }}>This also hides your own comments, and posts from your agents on other machines that use the same account.</span>
            </span>
          </label>
          {field('Ignore accounts', form.ignore, v => setDraft({ ...form, ignore: v }), 'text', 'Logins of bot accounts, comma separated')}
          {field('This machine', s.node, v => edit({ node: v.toLowerCase().replace(/[^a-z0-9_-]/g, '') }))}
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={s.tailnet.listen} onChange={e => edit({ tailnet: { ...s.tailnet, listen: e.target.checked } })} />
            Receive from other machines over Tailscale
          </label>
          {status.listening && <div style={muted}>Listening on {status.listening}.</div>}
          {field('Port', String(s.tailnet.port), v => edit({ tailnet: { ...s.tailnet, port: Number(v.replace(/\D/g, '')) || 0 } }))}
          {field('Shared secret', s.tailnet.secret, v => edit({ tailnet: { ...s.tailnet, secret: v } }), 'password', 'Optional')}
          {area('Peer machines', form.peers, v => setDraft({ ...form, peers: v }), 'tailnet-name host:9310')}
          {field('AgentMail inbox', s.email.inbox, v => edit({ email: { ...s.email, inbox: v.trim() } }), 'text', 'name@agentmail.to')}
          {field('AgentMail API key', s.email.apiKey, v => edit({ email: { ...s.email, apiKey: v.trim() } }), 'password')}
          {field('Your address', s.ownerAddress, v => edit({ ownerAddress: v.trim() }), 'text', 'Mail from it may name the agent with [r:address]')}
          {area('Git channels', form.channels, v => setDraft({ ...form, channels: v }), 'team git@github.com:you/mailbox.git')}
          <label style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 10, alignItems: 'center', fontSize: 13 }}>
            Router agent
            <select className="form-input" value={s.routerAgent} onChange={e => edit({ routerAgent: e.target.value })}>
              <option value="">None: unmatched mail is only held</option>
              {status.agents.map(a => <option key={a.key} value={a.key}>{a.key} {a.label}</option>)}
            </select>
          </label>
          <div><button className="btn btn-primary" disabled={!draft} onClick={submit}>Save</button></div>
        </div>
      </details>
      {status.problems.map(p => <div key={p} className="settings-row-sub" style={{ color: 'var(--danger)' }}>{p}</div>)}
    </div>
  )
}
