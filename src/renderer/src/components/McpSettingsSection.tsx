import React, { useEffect, useState } from 'react'
import { Boxes, Loader2, ChevronDown, Wrench } from 'lucide-react'
import { MCP_TOOL_IDS, type McpSettings, type McpToolId } from '../../../shared/types'
import { SAFETY_PRESET_LABELS, SAFETY_PRESET_DESCRIPTIONS, applySafetyPreset, detectSafetyPreset, type SafetyPreset } from '../../../shared/mcpSafety'
import SegmentedToggle from './SegmentedToggle'

const TOOL_LABELS: Record<McpToolId, string> = {
  'template-action': 'template-action — start/stop a Template',
  'info-templates': 'info-templates — list Templates, active state, ports',
  'info-models': 'info-models — list detected model files',
  'info-engines': 'info-engines - list installed engines',
  'info-tracked-backends': 'info-tracked-backends — tracked backend update status',
  'list-engine-parameters': 'list-engine-parameters — engine card parameters and presets',
  'engine-card-guide': 'engine-card-guide - how to write an engine card',
  'engine-card-check': 'engine-card-check - validate an engine card',
  'template-duplicate': 'template-duplicate — clone a Template',
  'template-create': 'template-create — create a new Template',
  'template-edit': 'template-edit — edit an existing Template',
  'total-ram': 'total-ram — total RAM / VRAM / combined',
  'free-ram': 'free-ram — free RAM / VRAM / combined',
  'apply-parameters-preset': 'apply-parameters-preset — Clean/Quick/FULL AUTO',
  'display-parameters-common': 'display-parameters-common — common param view',
  'display-parameters-full': 'display-parameters-full — full param view',
  'display-preview': 'display-preview — reconstructed launch command',
  'display-ts': 'display-ts — last-session tokens/sec',
  'benchmark': 'benchmark — 3-prompt speed test and its history',
  'logs': 'logs — list and read the Logs view',
  'switch-template': 'switch-template — lifecycle-only start/stop chain',
  'wait': 'wait - stall the reverse proxy queue',
  'sole-run': 'sole-run - one model at a time',
  'ac-register': 'ac-register - give an agent an address',
  'ac-inbox': 'ac-inbox - read messages',
  'ac-forget': 'ac-forget - give up an address',
  'ac-send': 'ac-send - message agents, machines, email',
  'ac-roster': 'ac-roster - list who can be messaged',
  'ac-watch': 'ac-watch - choose what is routed to an agent',
  'ac-route': 'ac-route - router duty for unmatched mail',
  'engine': 'engine - install, remove or set the install mode of an engine (installs software, deletes files)',
  'folder': 'folder - add, remove or star the models and engines folders'
}

export default function McpSettingsSection() {
  const [mcp, setMcp] = useState<McpSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [skill, setSkill] = useState<{ installed: boolean; dir: string; script: string } | null>(null)
  const [skillBusy, setSkillBusy] = useState(false)
  const [skillMsg, setSkillMsg] = useState<string | null>(null)
  useEffect(() => { window.api.getSkillState().then(setSkill).catch(() => setSkill(null)) }, [])
  async function skillAction(add: boolean) {
    setSkillBusy(true); setSkillMsg(null)
    try {
      if (add) {
        const res = await window.api.addSkillFiles()
        setSkillMsg(res.success ? 'Skill files written.' : (res.error || 'Failed to write skill files.'))
      } else {
        await window.api.removeSkillFiles()
        setSkillMsg('Skill files removed.')
      }
      setSkill(await window.api.getSkillState())
    } finally { setSkillBusy(false) }
  }
  const [toolsOpen, setToolsOpen] = useState(false)

  useEffect(() => {
    window.api.getMcpSettings().then(setMcp).catch(() => {})
  }, [])

  async function persist(next: McpSettings) {
    setMcp(next)
    setSaving(true)
    try { await window.api.setMcpSettings(next) } finally { setSaving(false) }
  }

  if (!mcp) return null

  const toggleTool = (id: McpToolId) => {
    persist({ ...mcp, tools: { ...mcp.tools, [id]: !mcp.tools[id] } })
  }

  return (
    <>
    <div className="settings-section">
      <div className="settings-section-title"><Boxes /> MCP Server {saving && <Loader2 size={13} className="spin" />}</div>

      <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          Lets an MCP client (or the generated skill below) control XLM Studio: start/stop Templates, inspect models/backends/RAM/VRAM, create/edit Templates, apply presets, and benchmark. Listens on 127.0.0.1 only, protected by a per-install token.
        </p>
        <div className="mmproj-widget-row" style={{ width: '100%' }}>
          <span className="mmproj-widget-label">Enable MCP Server</span>
          <label className="toggle">
            <input type="checkbox" checked={mcp.enabled} onChange={() => persist({ ...mcp, enabled: !mcp.enabled })} />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
      </div>

      {mcp.enabled && (
        <>
          <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
            <div className="mmproj-widget-row" style={{ width: '100%' }}>
              <span className="mmproj-widget-label">Serve with a SKILL instead</span>
              <label className="toggle">
                <input type="checkbox" checked={mcp.skillMode} onChange={() => persist({ ...mcp, skillMode: !mcp.skillMode })} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              When ON, the live MCP protocol server is not started: the skill below is used instead, so skill-based agents (Claude Code, Codex, OpenCode, etc.) control XLM Studio through its control script. The underlying control API still runs on 127.0.0.1 with the per-install token.
            </p>
          </div>

          <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
            <SegmentedToggle
              label="Safety preset"
              options={(Object.keys(SAFETY_PRESET_LABELS) as SafetyPreset[]).map(v => ({ value: v, label: SAFETY_PRESET_LABELS[v] }))}
              value={(detectSafetyPreset(mcp) ?? '') as SafetyPreset}
              onChange={v => persist(applySafetyPreset(mcp, v))}
            />
            <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              {(() => {
                const preset = detectSafetyPreset(mcp)
                return preset ? SAFETY_PRESET_DESCRIPTIONS[preset] : 'Custom: the Template edit switch and the engine and folder tools below do not match a preset.'
              })()}
            </p>
          </div>

          <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
            <div className="mmproj-widget-row" style={{ width: '100%' }}>
              <span className="mmproj-widget-label">Only allow Template edits via MCP for MCP-made Templates</span>
              <label className="toggle">
                <input type="checkbox" checked={mcp.restrictEditToMcpMade} onChange={() => persist({ ...mcp, restrictEditToMcpMade: !mcp.restrictEditToMcpMade })} />
                <span className="toggle-track"></span><span className="toggle-thumb"></span>
              </label>
            </div>
          </div>

          {/* No bottom border: the Tools block below draws its own top edge. */}
          <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8, borderBottom: 'none' }}>
            <span className="mmproj-widget-label">Benchmark history to keep per Template</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%' }}>
              <input
                type="range" min={1} max={20} step={1} value={mcp.maxBenchmarkHistory}
                style={{ flex: 1 }}
                onChange={(e) => persist({ ...mcp, maxBenchmarkHistory: Number(e.target.value) })}
              />
              <input
                type="number" min={1} max={20} step={1} value={mcp.maxBenchmarkHistory}
                className="form-input"
                style={{ width: 56, textAlign: 'center' }}
                onChange={(e) => {
                  const n = Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1)))
                  persist({ ...mcp, maxBenchmarkHistory: n })
                }}
              />
            </div>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              How many of each Template's most recent benchmark runs are kept (1–20, default 5). Older runs are dropped automatically. See benchmark below.
            </p>
          </div>

          {/* The tool list is long, so it lives in a collapsible window
              (closed by default) with an at-a-glance enabled count. */}
          <div className="collapsible-section" style={{ width: '100%' }}>
            <button
              type="button"
              className="collapsible-toggle"
              onClick={() => setToolsOpen(o => !o)}
              aria-expanded={toolsOpen}
            >
              <Wrench size={14} />
              <span>Tools</span>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>
                {MCP_TOOL_IDS.filter(id => mcp.tools[id] !== false).length} of {MCP_TOOL_IDS.length} enabled
              </span>
              <ChevronDown
                size={14}
                style={{ marginLeft: 'auto', transform: toolsOpen ? 'rotate(180deg)' : 'none', transition: 'transform 180ms' }}
              />
            </button>
            {toolsOpen && (
              <div className="collapsible-body" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {MCP_TOOL_IDS.map(id => (
                  <div className="mmproj-widget-row" style={{ width: '100%' }} key={id}>
                    <span style={{ fontSize: 12.5, fontFamily: 'var(--font-mono, monospace)' }}>{TOOL_LABELS[id]}</span>
                    <label className="toggle">
                      <input type="checkbox" checked={mcp.tools[id] !== false} onChange={() => toggleTool(id)} />
                      <span className="toggle-track"></span><span className="toggle-thumb"></span>
                    </label>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>

    <div className="settings-section">
      <div className="settings-section-title"><Boxes /> Skill</div>
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 12 }}>
        One skill for skill-based agents (Claude Code, Codex, OpenCode and others). It controls XLM Studio (start and stop Templates, inspect models and engines, benchmark; needs the MCP Server switched on) and it teaches the agent to write engine cards, from a request like "make a card for this engine (GitHub link) for XLM Studio (GitHub link)". The card material (guide, checker, example cards, this machine's folders) sits in its own <code>engine-cards/</code> folder and is read only when a card is being written, so the skill itself stays short.
        Written to <code>{skill?.dir ?? '~/.agents/skills/xlm-studio'}</code>{skill?.installed ? ' (added)' : ''}.
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn-secondary btn-sm" disabled={skillBusy} onClick={() => skillAction(true)}>{skill?.installed ? 'Update SKILL' : 'Add SKILL'}</button>
        <button className="btn btn-secondary btn-sm" disabled={skillBusy || !skill?.installed} onClick={() => skillAction(false)}>Remove SKILL</button>
        {skillMsg && <span style={{ fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center' }}>{skillMsg}</span>}
      </div>
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6, marginTop: 12 }}>
        For other programs, the control script is also kept at <code style={{ overflowWrap: 'anywhere' }}>{skill?.script ?? '~/.xlm-studio/xlm-studio-control.cjs'}</code>, whether or not the skill is added.
      </p>
    </div>
    </>
  )
}
