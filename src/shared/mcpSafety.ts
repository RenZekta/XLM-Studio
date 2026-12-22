import type { McpSettings } from './types'

// Three ready-made settings of what an MCP client may change. Each sets the same three
// switches (Template edits only for MCP-made Templates, the engine tool, the folder tool);
// every other tool switch is left as the user has it.
export type SafetyPreset = 'protected' | 'standard' | 'full'

interface PresetValues {
  restrictEditToMcpMade: boolean
  engine: boolean
  folder: boolean
}

export const SAFETY_PRESETS: Record<SafetyPreset, PresetValues> = {
  protected: { restrictEditToMcpMade: true, engine: false, folder: false },
  standard: { restrictEditToMcpMade: false, engine: false, folder: false },
  full: { restrictEditToMcpMade: false, engine: true, folder: true }
}

export const SAFETY_PRESET_LABELS: Record<SafetyPreset, string> = {
  protected: 'Protected',
  standard: 'Standard',
  full: 'Full Access'
}

export const SAFETY_PRESET_DESCRIPTIONS: Record<SafetyPreset, string> = {
  protected: 'An agent can only edit Templates it made itself. It cannot install or remove engines or change folders.',
  standard: 'An agent can edit any Template. It cannot install or remove engines or change folders.',
  full: 'An agent can edit any Template, install, remove and configure engines (this installs software and deletes files) and change the models and engines folders.'
}

export function applySafetyPreset(mcp: McpSettings, preset: SafetyPreset): McpSettings {
  const v = SAFETY_PRESETS[preset]
  return { ...mcp, restrictEditToMcpMade: v.restrictEditToMcpMade, tools: { ...mcp.tools, engine: v.engine, folder: v.folder } }
}

// The preset the switches match exactly, or null once they have been set some other way.
export function detectSafetyPreset(mcp: Pick<McpSettings, 'restrictEditToMcpMade' | 'tools'>): SafetyPreset | null {
  for (const id of Object.keys(SAFETY_PRESETS) as SafetyPreset[]) {
    const v = SAFETY_PRESETS[id]
    if (mcp.restrictEditToMcpMade === v.restrictEditToMcpMade && mcp.tools.engine === v.engine && mcp.tools.folder === v.folder) return id
  }
  return null
}
