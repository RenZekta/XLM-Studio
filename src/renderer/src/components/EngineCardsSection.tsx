import React, { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Download, FolderOpen, Puzzle, RefreshCw, ScanSearch, Terminal, X } from 'lucide-react'
import { useStore } from '../store/useStore'
import { cardPlatformsLabel, cardSupportsPlatform, type EngineCardInfo } from '../../../shared/engineCard'
import { hostPlatform } from './SourceBuildPanel'

// Engines described by a card file. Cards are plain JSON in the cards folder;
// a card that fails validation lists what to fix here and in a .errors.txt
// file beside it.
export default function EngineCardsSection() {
  const backends = useStore(s => s.backends)
  const engineUpdating = useStore(s => s.engineUpdating)
  const setView = useStore(s => s.setView)
  const setLogsSource = useStore(s => s.setLogsSource)
  const [cards, setCards] = useState<EngineCardInfo[]>([])
  // The skill that teaches an agent to write a card, added and removed like the control skill under MCP.
  const [skill, setSkill] = useState<{ installed: boolean; dir: string } | null>(null)
  const [skillBusy, setSkillBusy] = useState(false)
  const [skillMsg, setSkillMsg] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})

  const load = useCallback(() => {
    window.api.getEngineCards().then(setCards).catch(() => setCards([]))
  }, [])
  useEffect(() => { load() }, [load, backends])
  useEffect(() => { window.api.getCardSkillState().then(setSkill).catch(() => setSkill(null)) }, [])

  async function skillAction(add: boolean) {
    setSkillBusy(true); setSkillMsg(null)
    try {
      if (add) {
        const res = await window.api.addCardSkill()
        setSkillMsg(res.success ? 'Skill files written.' : (res.error || 'Failed to write the skill files.'))
      } else {
        await window.api.removeCardSkill()
        setSkillMsg('Skill files removed.')
      }
      setSkill(await window.api.getCardSkillState())
    } finally { setSkillBusy(false) }
  }

  // Only a card with install steps and no repository is installed from here;
  // one with a repository is installed in the Engine Tracker. Output goes to the Logs tab.
  async function install(id: string) {
    setNotes(n => ({ ...n, [id]: '' }))
    const r = await window.api.installCardEngine(id)
    setNotes(n => ({ ...n, [id]: r.success ? 'Installed.' : (r.error || 'Install failed.') }))
  }

  async function checkFork(id: string) {
    const r = await window.api.checkForkCard(id)
    setNotes(n => ({
      ...n,
      [id]: r.error ?? (r.missing.length === 0
        ? `All ${r.checked} parameters are known to ${r.build}.`
        : `${r.build} does not mention: ${r.missing.join(', ')}. Check them against the fork.`)
    }))
  }

  return (
    <div className="settings-section">
      <div className="settings-section-title"><Puzzle /> Engine Cards</div>
      <div className="flex gap-2" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
        <button type="button" className="btn btn-ghost" onClick={() => window.api.openEngineCardsFolder()}>
          <FolderOpen size={14} /> Open cards folder
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => window.api.refreshEngineCards().then(load)}>
          <RefreshCw size={14} /> Reload
        </button>
      </div>

      <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8, borderBottom: 'none', paddingLeft: 0, paddingRight: 0 }}>
        <div>
          <div className="settings-row-label">Skill for writing engine cards</div>
          <div className="settings-row-sub">
            Teaches a skill-based agent (Claude Code, Codex, OpenCode and others) to make a card for an engine from a request like "make a card for this engine (GitHub link) for XLM Studio (GitHub link)". It carries the card guide, a checker the agent runs on its card, and examples, and it tells the agent where this machine keeps cards and engines. It does not need MCP or XLM Studio to be running. Written to <code>{skill?.dir ?? '~/.agents/skills/xlm-studio-engine-card'}</code>
            {skill?.installed ? ' (added)' : ''}.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary btn-sm" disabled={skillBusy} onClick={() => skillAction(true)}>{skill?.installed ? 'Update SKILL' : 'Add SKILL'}</button>
          <button className="btn btn-secondary btn-sm" disabled={skillBusy || !skill?.installed} onClick={() => skillAction(false)}>Remove SKILL</button>
          {skillMsg && <span style={{ fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center' }}>{skillMsg}</span>}
        </div>
      </div>

      {cards.length === 0 ? (
        <div className="text-sm" style={{ color: 'var(--text-muted)' }}>No engine cards yet.</div>
      ) : (
        <div className="flex flex-col gap-2" style={{ width: '100%' }}>
          {cards.map(c => {
            const installed = c.valid && c.kind === 'engine' ? backends.filter(b => b.engine === c.id).length : 0
            const fromTracker = c.valid && c.kind === 'engine' && !!c.card?.source
            // An engine that does not run on this system stays listed, marked, with nothing to install.
            const platformLabel = c.valid && c.kind === 'engine' && c.card ? cardPlatformsLabel(c.card) : null
            const unsupported = !!(c.valid && c.kind === 'engine' && c.card && !cardSupportsPlatform(c.card, hostPlatform()))
            const installable = c.valid && c.kind === 'engine' && !unsupported && !c.card?.source && !!c.card?.install
            const key = `card:${c.id}`
            return (
              <div key={c.file} className="ext-folder-row" style={{ flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    {c.label}
                    <span className="version-badge" style={{ marginLeft: 8 }}>{c.source}</span>
                    {c.native && <span className="version-badge" style={{ marginLeft: 6 }} title={c.native}>native</span>}
                    {c.replaces && <span className="version-badge" style={{ marginLeft: 6 }}>replaces built-in</span>}
                    {platformLabel && <span className="version-badge" style={{ marginLeft: 6 }} title="The systems this engine runs on">{platformLabel}</span>}
                  </div>
                  {c.valid && c.kind === 'fork' ? (
                    <div className="text-sm" style={{ color: 'var(--text-muted)' }}>
                      llama.cpp fork {c.repo}{c.branch ? `@${c.branch}` : ''}, {c.paramCount} extra parameters. Install it in the Engine Tracker.
                    </div>
                  ) : c.valid ? (
                    <div className="text-sm" style={{ color: 'var(--text-muted)' }}>
                      {c.native
                        ? `Built into XLM Studio${installed > 0 ? `, ${installed} installed` : ''}. ${c.paramCount} parameters are read from this card.`
                        : unsupported
                        ? `Not available on this system: it runs on ${platformLabel?.replace(/ only$/, '')} only.`
                        : installed > 0
                        ? `${installed} installed`
                        : fromTracker
                          ? 'Not installed. Install it in the Engine Tracker.'
                          : installable
                            ? 'Not installed: Install runs its install steps.'
                            : `Not installed: put the engine in engines/${c.folder}`}
                    </div>
                  ) : (
                    <div className="text-sm" style={{ color: 'var(--danger)' }}>
                      <AlertCircle size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                      {c.file}
                      <ul style={{ margin: '4px 0 0 16px' }}>{c.errors.map(e => <li key={e}>{e}</li>)}</ul>
                    </div>
                  )}
                  {c.warnings.length > 0 && (
                    <ul className="text-sm" style={{ margin: '4px 0 0 16px', color: 'var(--warning)' }}>{c.warnings.map(w => <li key={w}>{w}</li>)}</ul>
                  )}
                  {notes[c.id] && <div className="text-sm" style={{ marginTop: 4, color: 'var(--text-muted)' }}>{notes[c.id]}</div>}
                </div>
                <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                  {installable && (engineUpdating[key]
                    ? <button type="button" className="btn btn-ghost" onClick={() => window.api.cancelCardInstall(key)}><X size={14} /> Cancel</button>
                    : <button type="button" className="btn btn-ghost" onClick={() => install(c.id)}><Download size={14} /> {installed > 0 ? 'Update' : 'Install'}</button>)}
                  {installable && (engineUpdating[key] || notes[c.id]) && (
                    <button type="button" className="btn btn-ghost" onClick={() => { setLogsSource(`build:${key}:install`); setView('logs') }}>
                      <Terminal size={14} /> Logs
                    </button>
                  )}
                  {c.valid && c.kind === 'fork' && (
                    <button type="button" className="btn btn-ghost" onClick={() => checkFork(c.id)} title="Runs the installed build with --help and lists card parameters it does not mention">
                      <ScanSearch size={14} /> Check parameters
                    </button>
                  )}
                  {c.valid && c.kind === 'engine' && !c.native && (
                    <button type="button" className="btn btn-ghost" onClick={() => window.api.openEngineFolder(c.id)}>
                      <FolderOpen size={14} /> Open engine folder
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
