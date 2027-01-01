// The parts of an engine card beyond launching: rules between parameters,
// blocks of extra UI, presets, override sections, checkpoints, the memory
// estimator and how the engine is installed. Types and checks only; the
// resolver that applies them is cardRules.ts.

import { REPO_SLUG_RE } from './repoSlug'
import { TOOL_LABELS, type ToolId } from './buildTools'
import type { CommandParam, NativeLayout, NativeSectionDef } from './types'
import { parseExpr, parseTemplate, exprRefs, templateRefs, type Ast } from './cardExpr'

export type CardTone = 'info' | 'success' | 'warning' | 'danger' | 'muted'
export const CARD_TONES: CardTone[] = ['info', 'success', 'warning', 'danger', 'muted']

// A value that may be computed: a literal, or { "expr": "..." }.
export interface DynExpr { expr: string }

export interface CardEffect {
  show?: string[]
  hide?: string[]
  enable?: string[]
  disable?: string[]
  force?: Record<string, unknown>
  default?: Record<string, unknown>
  clamp?: { arg: string; min?: unknown; max?: unknown }
  require?: string[]
  message?: string
  warn?: string
  tone?: CardTone
  at?: string
}

export interface CardRule {
  id?: string
  when: string
  then?: CardEffect[]
  else?: CardEffect[]
}

export type BlockKind = 'banner' | 'stat' | 'group' | 'divider' | 'estimate' | 'context' | 'mmproj' | 'speculation' | 'sampling' | 'chatTemplate' | 'reasoning' | 'override' | 'moe' | 'server'

// The values a sampling preset holds, which a `sampling` block maps onto parameters.
export const SAMPLING_KEYS = ['temperature', 'topK', 'topP', 'minP', 'repeatPenalty', 'presencePenalty'] as const

// A drafter the engine can also read from a file the user names. `id` is the word the list parameter
// takes for the drafter the engine finds itself; `detect` is the kind of sidecar file, found beside
// the model, that fills the path (its name must contain `id`).
export interface DrafterFile {
  id: string
  label: string
  placeholder?: string
  detect?: 'draft-model' | 'dflash2'
}

export interface SpeculationMethod {
  id: string
  label: string
  description?: string
  // What choosing the method sets; every parameter any method sets is cleared first.
  args: Record<string, unknown>
  // Parameters shown inside the block while the method is chosen.
  fields?: string[]
  // The method is offered only while this holds (an expression).
  when?: string
}
export type BlockPlace = 'start' | 'end' | { after: string }

export interface CardBlock {
  id: string
  kind: BlockKind
  // A category name. Blocks without one go to the first category.
  section?: string
  at?: BlockPlace
  when?: string
  tone?: CardTone
  text?: string
  label?: string
  // stat: an expression
  value?: string
  // group: a boolean parameter that switches the group's members on
  enabledBy?: string
  commands?: string[]
  // context: the number parameter edited as the context size; mmproj: the projector path parameter
  arg?: string
  // context: an internal boolean that switches the slider to the 2x ladder
  ladder?: string
  // context: booleans shown as checkboxes under the slider
  checks?: Array<{ arg: string; label?: string }>
  // context: a line under the slider, with ${expr} parts
  note?: string
  // mmproj: parameters shown inside the block, dimmed while the projector is off
  fields?: string[]
  // context: `auto` is the app's own handling of the llama.cpp engine: the row keeps its switches in the app's own
  // settings (`__ctxUse2xIncrements`, `__yarnAutoScale`, read `__autoCtxFill`) instead of `ladder` and `checks`, which
  // it then does not use, and it draws the whole row, so the parameter is hidden from the list.
  // speculation: `auto` is the app's own handling of the llama.cpp engine: the method is found from the model's
  // files and applied once, each method (tiers T1-T6) has its own draft settings, the n-gram modifiers stack on
  // --spec-type and the draft model's KV types follow the build's. It uses that engine's parameter names, so
  // the card must have them; its `methods` are not used.
  // mmproj: the app's own handling of the projector. `auto` looks for projector files next to the model,
  // switches the projector on by itself (as the Overrides say) and offers Automatic or Manual selection;
  // `offload` names the flag that keeps the projector in RAM, with the app's Follow global / Disabled /
  // Enabled choice (only the llama.cpp engine acts on it); `device` is the parameter that names the GPU
  // for the projector, offered with several GPUs.
  auto?: boolean
  offload?: string
  device?: string
  // override: a setting of this Template that the app itself reads (a name starting with "__"), as a switch or a
  // choice. `row` is the row's label, `note` the line under the heading; `on`/`off` are what a switch stores
  // (true/false unless given), `initial` what the setting reads as while unset, `choices` the segments of a choice
  // (the first is the initial), `texts` the line shown under the row while the setting holds that value (keyed by
  // the value as text), and `drops` the parameters a change removes.
  // moe: the number-of-active-experts parameter (`active`, which need not be a listed parameter), the one that moves
  // expert weights onto the CPU layers (`cpu`) and the GPU-layers parameter that has to be set by hand before that
  // one can be (`gpuLayers`).
  // server: the host and API key parameters. The block also edits the Template's own port, so only the app's
  // Template editor draws it.
  host?: string
  apiKey?: string
  active?: string
  cpu?: string
  gpuLayers?: string
  key?: string
  control?: 'switch' | 'choice'
  row?: string
  on?: string | number | boolean
  off?: string | number | boolean
  initial?: string | number | boolean
  choices?: { value: string; label: string }[]
  texts?: Record<string, string>
  drops?: string[]
  // speculation: the ways to speculate; none chosen is off, shown as "Off" or as `offLabel` ("Default" where the engine
  // speculates by itself when nothing is set)
  methods?: SpeculationMethod[]
  // speculation: with `arg` a comma-separated list of drafters, each of these may be a file path in it
  files?: DrafterFile[]
  offLabel?: string
  // speculation: what nothing chosen means, written under the choice
  offDescription?: string
  // sampling: which parameter each preset value goes to ("temperature": "--temp")
  map?: Record<string, string>
  // In the app's own editors: the heading the Edit Layout list shows, and the words a search matches
  title?: string
  keywords?: string
  // chatTemplate: the flag that turns the chat template on (`arg`), the one that carries its text
  // (`template`), the one that names a file for it (`file`) and the one that keeps reasoning across turns
  // (`preserve`). reasoning: the budget flag (`arg`), the message flag (`message`), and the budget's
  // start value and top end (`start`, `top`).
  template?: string
  file?: string
  preserve?: string
  message?: string
  start?: number
  top?: number
  // Whether the block is in the Common view. A composite block is by default when one of the
  // parameters it mainly edits is common; the other kinds are always shown.
  common?: boolean
}

// What an app-drawn editor takes from the card of its engine: how it groups the parameters, the rows it
// leaves to other widgets, the blocks it draws (in list order, at the start of their section) and the
// widgets above the sections.
export function nativeLayoutOf(card: { params?: { blocks?: CardBlock[]; chrome?: CardChrome; sections?: NativeSectionDef[]; hidden?: string[]; presets?: CardPreset[] } }): NativeLayout {
  const blocks = (card.params?.blocks ?? []).filter(b => NATIVE_GENERIC_KINDS.includes(b.kind)).map(b => ({
    id: b.id, block: b, section: b.section ?? '', title: b.title ?? b.label ?? b.id, keywords: b.keywords ?? '',
    ...(b.common === false ? { common: false } : {})
  }))
  return {
    ...(card.params?.sections ? { sections: card.params.sections } : {}),
    hidden: card.params?.hidden ?? [],
    ...(card.params?.presets ? { presets: card.params.presets } : {}),
    blocks,
    chrome: { header: card.params?.chrome?.header ?? [], top: card.params?.chrome?.top ?? [] }
  }
}

// Whether a block is shown in the Common view, given the card's common parameters.
export function blockInCommon(b: CardBlock, common: ReadonlySet<string>): boolean {
  if (b.common !== undefined) return b.common
  if (b.kind === 'context' || b.kind === 'mmproj' || b.kind === 'chatTemplate' || b.kind === 'reasoning') return !!b.arg && common.has(b.arg)
  if (b.kind === 'speculation') return (b.methods ?? []).some(m => Object.keys(m.args ?? {}).some(a => common.has(a)))
  if (b.kind === 'sampling') return Object.values(b.map ?? {}).some(a => common.has(a))
  return true
}

// The parameters a block shows itself, so the list does not show them a second time.
export function blockBoundArgs(blocks: CardBlock[] | undefined): Set<string> {
  const out = new Set<string>()
  for (const b of blocks ?? []) {
    if (b.kind === 'context') {
      if (b.arg) out.add(b.arg)
      if (b.ladder) out.add(b.ladder)
      for (const c of b.checks ?? []) out.add(c.arg)
    } else if (b.kind === 'mmproj') {
      if (b.arg) out.add(b.arg)
      if (b.device) out.add(b.device)
      for (const f of b.fields ?? []) out.add(f)
    } else if (b.kind === 'chatTemplate') {
      for (const a of [b.arg, b.template, b.file, b.preserve]) if (a) out.add(a)
    } else if (b.kind === 'reasoning') {
      for (const a of [b.arg, b.message]) if (a) out.add(a)
    } else if (b.kind === 'server') {
      for (const a of [b.host, b.apiKey]) if (a) out.add(a)
    } else if (b.kind === 'moe') {
      for (const a of [b.active, b.cpu]) if (a) out.add(a)
    } else if (b.kind === 'speculation') {
      if (b.files && b.arg) out.add(b.arg)
      for (const m of b.methods ?? []) {
        for (const a of Object.keys(m.args ?? {})) out.add(a)
        for (const f of m.fields ?? []) out.add(f)
      }
    }
  }
  return out
}

export type PresetRole = 'auto' | 'quick' | 'manual'
export const PRESET_ROLES: PresetRole[] = ['auto', 'quick', 'manual']

export interface CardPreset {
  id: string
  name: string
  description?: string
  // Values are literals or expressions. The ones the app supplies (recommendedThreads(), fitContext(n), ...)
  // are in cardExpr.EXPR_APP_FUNCTIONS.
  args: Record<string, unknown>
  mode?: 'merge' | 'replace'
  // A card that names roles gets the three-way bar: FULL AUTO (the engine's own automatic setup), Quick
  // (a sensible baseline) and Manual (clear what the engine tunes). Presets without a role stay buttons.
  role?: PresetRole
  // Another preset of the card whose values apply first (FULL AUTO is Quick plus what makes it automatic).
  extends?: string
  // With mode "replace": parameters that survive the clearing, by flag or "category:<name>".
  keep?: string[]
}

export interface OverrideField {
  id: string
  label: string
  type: 'boolean' | 'number' | 'string' | 'select'
  description?: string
  min?: number
  max?: number
  options?: string[]
  // The parameter this field forces on every Template of the engine. A field without one is a setting only the
  // card's own expressions read (`overrides.engine.<id>`); it then needs a `default` and forces nothing.
  applyTo?: string
  default?: number | string | boolean
  // A number with `min` and `max` can be drawn as a slider (`step` sets its stride).
  widget?: 'slider'
  step?: number
  // Computes what is forced from the field's value; the value itself when left out.
  value?: string
}

export interface OverrideSection {
  id: string
  title: string
  icon?: string
  fields: OverrideField[]
}

export interface CardOverrides {
  sections?: OverrideSection[]
  // Which parameter each global setting of the app drives.
  global?: Partial<Record<GlobalOverrideKey, string>>
}

export const GLOBAL_OVERRIDE_KEYS = ['parallel', 'threads'] as const
export type GlobalOverrideKey = typeof GLOBAL_OVERRIDE_KEYS[number]

export interface CardHttpSpec {
  method?: 'POST' | 'PUT' | 'GET'
  path: string
  body?: Record<string, string | number | boolean>
}

export interface CardCheckpoints {
  // The flag that gives the engine a checkpoint file or directory.
  enable?: { arg: string; value?: string; directory?: boolean }
  save?: CardHttpSpec
  restore?: CardHttpSpec
  // The engine saves and restores by itself; the app only names the place.
  automatic?: boolean
  // Settings saving depends on, given where the Template has none (or 0).
  also?: Record<string, number | string>
}

export const MEMORY_FIELDS = ['contextLength', 'cacheTypeK', 'cacheTypeV', 'parallel', 'gpuLayers'] as const
export type MemoryField = typeof MEMORY_FIELDS[number]

export interface CardMemory {
  estimator: 'llama' | 'radiance'
  map: Partial<Record<MemoryField, string>>
}

export interface CardInstallStep {
  // One program and its arguments, run without a shell inside the engine's clone.
  run: string[]
  platform?: Array<'windows' | 'macos' | 'linux'>
}

export interface CardInstall {
  steps: CardInstallStep[]
  tools?: ToolId[]
}

export interface CardSource {
  repo: string
  branch?: string
  // Each operating system keeps a clone of its own in the engines folder, for an
  // engine whose build output belongs to one OS and the engines folder is shared
  // between systems (dual boot). Engine cards only.
  perOs?: boolean
}

// Prebuilt downloads: for each platform, patterns (regular expressions, case
// insensitive) tested against the asset names of the latest release of the
// source repository. The first pattern with a match picks the asset.
export interface CardRelease {
  assets: Partial<Record<'windows' | 'macos' | 'linux' | 'default', string[]>>
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const hasExpr = (v: unknown): v is DynExpr => isObj(v) && typeof v.expr === 'string'

export interface LogicInput {
  raw: Record<string, unknown>
  // Declared parameters by arg.
  params: Map<string, CommandParam>
  categories: string[]
  errors: string[]
  warnings: string[]
}

export interface CardLogic {
  rules?: CardRule[]
  blocks?: CardBlock[]
  presets?: CardPreset[]
  chrome?: CardChrome
  sections?: NativeSectionDef[]
  hidden?: string[]
  overrides?: CardOverrides
  checkpoints?: CardCheckpoints
  memory?: CardMemory
}

function checkExpr(src: unknown, where: string, input: LogicInput, what = 'expression'): Ast | null {
  if (typeof src !== 'string') { input.errors.push(`${where}: ${what} must be a string`); return null }
  const parsed = parseExpr(src)
  if ('error' in parsed) { input.errors.push(`${where}: ${parsed.error} (at ${parsed.at}) in "${src}"`); return null }
  for (const a of exprRefs(parsed.ast).args) if (!input.params.has(a)) input.errors.push(`${where}: "${a}" is not a parameter of this card`)
  return parsed.ast
}

function checkText(text: unknown, where: string, input: LogicInput): void {
  if (typeof text !== 'string') { input.errors.push(`${where}: must be text`); return }
  const parsed = parseTemplate(text)
  if ('error' in parsed) { input.errors.push(`${where}: ${parsed.error} (at ${parsed.at})`); return }
  for (const a of templateRefs(parsed.parts).args) if (!input.params.has(a)) input.errors.push(`${where}: "${a}" is not a parameter of this card`)
}

// A literal or { expr }. A literal is also compared with the parameter's type.
function checkDynValue(v: unknown, where: string, input: LogicInput, param?: CommandParam): void {
  if (hasExpr(v)) { checkExpr(v.expr, where, input); return }
  if (!param || v === null) return
  const ok = param.type === 'boolean' ? typeof v === 'boolean'
    : param.type === 'number' ? typeof v === 'number'
    : param.widget === 'list' || param.widget === 'keyvalue' ? Array.isArray(v) && v.every(x => typeof x === 'string')
    : typeof v === 'string' || typeof v === 'number'
  if (!ok) input.errors.push(`${where}: ${param.arg} is a ${param.widget === 'list' || param.widget === 'keyvalue' ? 'list' : param.type}; ${JSON.stringify(v)} does not fit`)
  else if (param.type === 'select' && typeof v === 'string' && v !== '' && !param.options?.includes(v) && !param.optionsBy) {
    input.errors.push(`${where}: "${v}" is not one of the options of ${param.arg}`)
  }
}

function targetList(v: unknown, where: string, input: LogicInput): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.some(x => typeof x !== 'string')) { input.errors.push(`${where}: must be a list of parameter args`); return [] }
  for (const a of v as string[]) if (!input.params.has(a)) input.errors.push(`${where}: "${a}" is not a parameter of this card`)
  return v as string[]
}

const ACTIONS = ['show', 'hide', 'enable', 'disable', 'force', 'default', 'clamp', 'require', 'warn'] as const

function checkEffect(e: unknown, where: string, input: LogicInput): CardEffect | null {
  if (!isObj(e)) { input.errors.push(`${where}: must be an object`); return null }
  const present = ACTIONS.filter(k => e[k] !== undefined)
  if (present.length !== 1) { input.errors.push(`${where}: needs exactly one of ${ACTIONS.join(', ')}`); return null }
  const action = present[0]
  const known: string[] = [action]
  if (action === 'require') known.push('message')
  if (action === 'warn') known.push('tone', 'at')
  for (const k of Object.keys(e)) if (!known.includes(k)) input.warnings.push(`${where}: unknown key "${k}" is ignored`)
  const out: CardEffect = {}
  switch (action) {
    case 'show': case 'hide': case 'enable': case 'disable': out[action] = targetList(e[action], `${where}.${action}`, input); break
    case 'require':
      out.require = targetList(e.require, `${where}.require`, input)
      if (e.message !== undefined) { if (typeof e.message === 'string') out.message = e.message; else input.errors.push(`${where}.message: must be text`) }
      break
    case 'force': case 'default': {
      const map = e[action]
      if (!isObj(map) || Object.keys(map).length === 0) { input.errors.push(`${where}.${action}: must map parameter args to values`); break }
      for (const [arg, v] of Object.entries(map)) {
        const p = input.params.get(arg)
        if (!p) { input.errors.push(`${where}.${action}: "${arg}" is not a parameter of this card`); continue }
        checkDynValue(v, `${where}.${action}["${arg}"]`, input, p)
      }
      out[action] = map
      break
    }
    case 'clamp': {
      const c = e.clamp
      if (!isObj(c) || typeof c.arg !== 'string') { input.errors.push(`${where}.clamp: needs "arg" and "min" and/or "max"`); break }
      const p = input.params.get(c.arg)
      if (!p) input.errors.push(`${where}.clamp: "${c.arg}" is not a parameter of this card`)
      else if (p.type !== 'number') input.errors.push(`${where}.clamp: "${c.arg}" is not a number`)
      if (c.min === undefined && c.max === undefined) input.errors.push(`${where}.clamp: needs "min" and/or "max"`)
      for (const k of ['min', 'max']) if (c[k] !== undefined && !hasExpr(c[k]) && typeof c[k] !== 'number') input.errors.push(`${where}.clamp.${k}: must be a number or { "expr": "..." }`)
      for (const k of ['min', 'max']) if (hasExpr(c[k])) checkExpr((c[k] as DynExpr).expr, `${where}.clamp.${k}`, input)
      out.clamp = c as CardEffect['clamp']
      break
    }
    case 'warn':
      checkText(e.warn, `${where}.warn`, input)
      out.warn = e.warn as string
      if (e.tone !== undefined) { if (CARD_TONES.includes(e.tone as CardTone)) out.tone = e.tone as CardTone; else input.errors.push(`${where}.tone: must be one of ${CARD_TONES.join(', ')}`) }
      if (e.at !== undefined) {
        if (typeof e.at === 'string' && (input.params.has(e.at) || input.categories.includes(e.at))) out.at = e.at
        else input.errors.push(`${where}.at: must name a parameter or a category`)
      }
      break
  }
  return out
}

function checkRules(raw: unknown, input: LogicInput): CardRule[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) { input.errors.push('params.rules: must be a list'); return undefined }
  const out: CardRule[] = []
  const ids = new Set<string>()
  raw.forEach((r, i) => {
    const where = `params.rules[${i}]`
    if (!isObj(r)) { input.errors.push(`${where}: must be an object`); return }
    for (const k of Object.keys(r)) if (!['id', 'when', 'then', 'else'].includes(k)) input.warnings.push(`${where}: unknown key "${k}" is ignored`)
    if (r.id !== undefined) {
      if (!isStr(r.id)) input.errors.push(`${where}.id: must be text`)
      else if (ids.has(r.id)) input.errors.push(`${where}.id: "${r.id}" is used twice`)
      else ids.add(r.id)
    }
    checkExpr(r.when, `${where}.when`, input)
    if (r.then === undefined && r.else === undefined) input.errors.push(`${where}: needs "then" and/or "else"`)
    const rule: CardRule = { when: r.when as string, ...(typeof r.id === 'string' ? { id: r.id } : {}) }
    for (const branch of ['then', 'else'] as const) {
      const list = r[branch]
      if (list === undefined) continue
      if (!Array.isArray(list)) { input.errors.push(`${where}.${branch}: must be a list of effects`); continue }
      rule[branch] = list.map((e, j) => checkEffect(e, `${where}.${branch}[${j}]`, input)).filter((e): e is CardEffect => !!e)
    }
    out.push(rule)
  })
  return out
}

const BLOCK_KINDS: BlockKind[] = ['banner', 'stat', 'group', 'divider', 'estimate', 'context', 'mmproj', 'speculation', 'sampling', 'chatTemplate', 'reasoning', 'override', 'moe', 'server']

// Block kinds the app's own editors draw with the generic component, as any card's editor does; the others
// are not drawn there.
export const NATIVE_GENERIC_KINDS: BlockKind[] = ['context', 'mmproj', 'speculation', 'sampling', 'override', 'moe', 'server', 'chatTemplate', 'reasoning']

// The widgets the app draws above the parameter list of its own editors, by engine: what a card of that
// engine may name in `params.chrome`. The code is in the editors (CmdParamsEditor, EngineParamsEditor); the
// card decides which of them show, where and in which view.
export const NATIVE_HOOKS: Record<string, { header: string[]; top: string[] }> = {
  'llama.cpp': {
    header: ['preset-bar', 'view-toggle', 'locked-note', 'cpu-info', 'model-info', 'vram-budget'],
    top: ['memory-control', 'search']
  },
  strata: {
    header: ['preset-bar', 'view-toggle', 'locked-note', 'preset-note'],
    top: ['memory-estimate', 'shards-note', 'guard-warning', 'launch-warnings', 'verdict-note']
  }
}

// params.sections and params.hidden: how the editor groups the parameters and which it has no row for.
function checkSections(raw: unknown, input: LogicInput): NativeSectionDef[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) { input.errors.push('params.sections: must be a list'); return undefined }
  const out: NativeSectionDef[] = []
  const keys = new Set<string>()
  const argList = (list: unknown, where: string): string[] | undefined => {
    if (list === undefined) return undefined
    if (!Array.isArray(list) || !list.every(x => typeof x === 'string')) { input.errors.push(`${where}: must be a list of parameter names`); return undefined }
    for (const a of list as string[]) if (!input.params.has(a)) input.errors.push(`${where}: "${a}" is not a parameter of this card`)
    return list as string[]
  }
  raw.forEach((d, i) => {
    const where = `params.sections[${i}]`
    if (!isObj(d)) { input.errors.push(`${where}: must be an object`); return }
    for (const k of Object.keys(d)) if (!['key', 'iconFrom', 'from', 'lead'].includes(k)) input.warnings.push(`${where}: unknown key "${k}" is ignored`)
    if (!isStr(d.key)) { input.errors.push(`${where}.key: required`); return }
    if (keys.has(d.key)) input.errors.push(`${where}.key: "${d.key}" is used twice`)
    keys.add(d.key)
    if (!(typeof d.iconFrom === 'string' && input.categories.includes(d.iconFrom))) input.errors.push(`${where}.iconFrom: must be a category`)
    if (!Array.isArray(d.from) || d.from.length === 0) { input.errors.push(`${where}.from: must list at least one { "category": ... }`); return }
    const from: NativeSectionDef['from'] = []
    d.from.forEach((f, j) => {
      const w = `${where}.from[${j}]`
      if (!isObj(f) || typeof f.category !== 'string' || !input.categories.includes(f.category)) { input.errors.push(`${w}.category: must be a category`); return }
      from.push({ category: f.category, ...(argList(f.only, `${w}.only`) ? { only: f.only as string[] } : {}), ...(argList(f.skip, `${w}.skip`) ? { skip: f.skip as string[] } : {}) })
    })
    const lead = argList(d.lead, `${where}.lead`)
    out.push({ key: d.key as string, iconFrom: d.iconFrom as string, from, ...(lead ? { lead } : {}) })
  })
  return out
}

function checkHidden(raw: unknown, input: LogicInput): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || !raw.every(x => typeof x === 'string')) { input.errors.push('params.hidden: must be a list of parameter names'); return undefined }
  for (const a of raw as string[]) if (!input.params.has(a)) input.errors.push(`params.hidden: "${a}" is not a parameter of this card`)
  return raw as string[]
}

export interface CardChrome { header?: string[]; top?: string[] }

function checkChrome(raw: unknown, input: LogicInput): CardChrome | undefined {
  if (raw === undefined) return undefined
  const hooks = typeof input.raw.native === 'string' && typeof input.raw.id === 'string' ? NATIVE_HOOKS[input.raw.id] : undefined
  if (!hooks) { input.errors.push('params.chrome: only the card of an engine the app draws itself has widgets to place'); return undefined }
  if (!isObj(raw)) { input.errors.push('params.chrome: must be an object with "header" and "top" lists'); return undefined }
  const out: CardChrome = {}
  for (const k of Object.keys(raw)) if (k !== 'header' && k !== 'top') input.warnings.push(`params.chrome: unknown key "${k}" is ignored`)
  for (const part of ['header', 'top'] as const) {
    const list = raw[part]
    if (list === undefined) continue
    if (!Array.isArray(list) || !list.every(x => typeof x === 'string')) { input.errors.push(`params.chrome.${part}: must be a list of widget names`); continue }
    for (const name of list as string[]) if (!hooks[part].includes(name)) input.errors.push(`params.chrome.${part}: "${name}" is not a widget of this engine's editor (${hooks[part].join(', ')})`)
    out[part] = list as string[]
  }
  return out
}

// A parameter the block names: it must exist and be of one of the types.
function blockParam(name: unknown, types: string[], where: string, input: LogicInput): CommandParam | null {
  if (typeof name !== 'string') { input.errors.push(`${where}: must name a parameter`); return null }
  const p = input.params.get(name)
  if (!p) { input.errors.push(`${where}: "${name}" is not a parameter of this card`); return null }
  if (!types.includes(p.type)) input.errors.push(`${where}: "${name}" is ${p.type}, but a ${types.join(' or ')} parameter is needed here`)
  return p
}

function checkChatTemplateBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  blockParam(b.arg, ['boolean'], `${where}.arg`, input)
  blockParam(b.template, ['string'], `${where}.template`, input)
  if (b.file !== undefined) blockParam(b.file, ['string'], `${where}.file`, input)
  if (b.preserve !== undefined) blockParam(b.preserve, ['boolean'], `${where}.preserve`, input)
}

function checkReasoningBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  blockParam(b.arg, ['number'], `${where}.arg`, input)
  if (b.message !== undefined) blockParam(b.message, ['string'], `${where}.message`, input)
  for (const k of ['start', 'top'] as const) if (b[k] !== undefined && typeof b[k] !== 'number') input.errors.push(`${where}.${k}: must be a number`)
}

function checkContextBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  const arg = blockParam(b.arg, ['number'], `${where}.arg`, input)
  if (b.ladder !== undefined) {
    const l = blockParam(b.ladder, ['boolean'], `${where}.ladder`, input)
    if (l && !l.internal) input.warnings.push(`${where}.ladder: "${l.arg}" is sent to the engine; make it "internal": true so it only switches the slider`)
  }
  if (b.checks !== undefined) {
    if (!Array.isArray(b.checks)) input.errors.push(`${where}.checks: must be a list`)
    else b.checks.forEach((c, i) => {
      if (!isObj(c)) { input.errors.push(`${where}.checks[${i}]: must be an object`); return }
      blockParam(c.arg, ['boolean'], `${where}.checks[${i}].arg`, input)
      if (c.label !== undefined && !isStr(c.label)) input.errors.push(`${where}.checks[${i}].label: must be text`)
    })
  }
  if (b.auto !== undefined && typeof b.auto !== 'boolean') input.errors.push(`${where}.auto: must be true or false`)
  if (b.note !== undefined) checkText(b.note, `${where}.note`, input)
  if (arg && !arg.widget && arg.min === undefined && arg.exprs?.max === undefined) input.warnings.push(`${where}.arg: "${arg.arg}" has no "max", so the slider has no end; set "max" on it`)
}

function checkMmprojBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  blockParam(b.arg, ['string', 'text'], `${where}.arg`, input)
  if (b.fields !== undefined) targetList(b.fields, `${where}.fields`, input)
  if (b.auto !== undefined && typeof b.auto !== 'boolean') input.errors.push(`${where}.auto: must be true or false`)
  if (b.offload !== undefined && !isStr(b.offload)) input.errors.push(`${where}.offload: must be the flag that keeps the projector in RAM`)
  if (b.device !== undefined) blockParam(b.device, ['string', 'text'], `${where}.device`, input)
}

// The parameters the app's own speculative decoding handling (`auto`) reads and writes.
const AUTO_SPEC_PARAMS: [string, string][] = [
  ['--spec-type', 'string'], ['--spec-draft-model', 'string'], ['--spec-draft-n-max', 'number'], ['--spec-draft-n-min', 'number'],
  ['--spec-draft-p-min', 'number'], ['--spec-draft-type-k', 'select'], ['--spec-draft-type-v', 'select']
]

function checkMoeBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  if (!isStr(b.active)) input.errors.push(`${where}.active: must be the name of the parameter for the number of active experts`)
  blockParam(b.cpu, ['number'], `${where}.cpu`, input)
  blockParam(b.gpuLayers, ['string', 'text', 'number'], `${where}.gpuLayers`, input)
}

function checkOverrideBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  if (!isStr(b.key) || !b.key.startsWith('__')) input.errors.push(`${where}.key: must be the name of a setting of the app, starting with "__"`)
  if (b.control !== 'switch' && b.control !== 'choice') input.errors.push(`${where}.control: must be "switch" or "choice"`)
  for (const k of ['row', 'note'] as const) if (b[k] !== undefined && !isStr(b[k])) input.errors.push(`${where}.${k}: must be text`)
  const scalar = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
  for (const k of ['on', 'off', 'initial'] as const) if (b[k] !== undefined && !scalar(b[k])) input.errors.push(`${where}.${k}: must be text, a number or true/false`)
  if (b.control === 'choice') {
    const ok = Array.isArray(b.choices) && b.choices.length >= 2 && b.choices.every(c => isObj(c) && isStr(c.value) && isStr(c.label))
    if (!ok) input.errors.push(`${where}.choices: a choice needs a list of at least two { "value", "label" }`)
  } else if (b.choices !== undefined) input.warnings.push(`${where}.choices: only a choice uses them`)
  if (b.texts !== undefined && !(isObj(b.texts) && Object.values(b.texts).every(isStr))) input.errors.push(`${where}.texts: must map a value to a line of text`)
  if (b.drops !== undefined) targetList(b.drops, `${where}.drops`, input)
}

function checkSpeculationBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  if (b.offLabel !== undefined && !isStr(b.offLabel)) input.errors.push(`${where}.offLabel: must be text`)
  if (b.offDescription !== undefined && !isStr(b.offDescription)) input.errors.push(`${where}.offDescription: must be text`)
  if (b.auto !== undefined && typeof b.auto !== 'boolean') input.errors.push(`${where}.auto: must be true or false`)
  if (b.auto === true) for (const [arg, type] of AUTO_SPEC_PARAMS) {
    const p = input.params.get(arg)
    if (!p) input.errors.push(`${where}.auto: needs the parameter \"${arg}\"`)
    else if (p.type !== type && !(type === 'string' && p.type === 'text')) input.warnings.push(`${where}.auto: \"${arg}\" is ${p.type}, expected ${type}`)
  }
  if (!Array.isArray(b.methods) || b.methods.length === 0) { input.errors.push(`${where}.methods: must be a non-empty list`); return }
  if (b.files !== undefined) {
    blockParam(b.arg, ['string', 'text'], `${where}.arg`, input)
    if (!Array.isArray(b.files) || b.files.length === 0) input.errors.push(`${where}.files: must be a non-empty list`)
    else b.files.forEach((f, i) => {
      const w = `${where}.files[${i}]`
      if (!isObj(f)) { input.errors.push(`${w}: must be an object`); return }
      if (!isStr(f.id) || !/^[A-Za-z0-9._-]+$/.test(f.id)) input.errors.push(`${w}.id: required, letters, digits, ".", "_" or "-"`)
      if (!isStr(f.label)) input.errors.push(`${w}.label: required`)
      if (f.placeholder !== undefined && !isStr(f.placeholder)) input.errors.push(`${w}.placeholder: must be text`)
      if (f.detect !== undefined && f.detect !== 'draft-model' && f.detect !== 'dflash2') input.errors.push(`${w}.detect: must be "draft-model" or "dflash2"`)
    })
  }
  const ids = new Set<string>()
  b.methods.forEach((m, i) => {
    const w = `${where}.methods[${i}]`
    if (!isObj(m)) { input.errors.push(`${w}: must be an object`); return }
    if (!isStr(m.id) || !/^[A-Za-z0-9._-]+$/.test(m.id)) input.errors.push(`${w}.id: required, letters, digits, ".", "_" or "-"`)
    else if (ids.has(m.id)) input.errors.push(`${w}.id: "${m.id}" is used twice`)
    else ids.add(m.id)
    if (!isStr(m.label)) input.errors.push(`${w}.label: required`)
    for (const k of Object.keys(m)) if (!['id', 'label', 'description', 'args', 'fields', 'when'].includes(k)) input.warnings.push(`${w}: unknown key "${k}" is ignored`)
    if (!isObj(m.args)) input.errors.push(`${w}.args: must be an object of parameter values`)
    else for (const [arg, v] of Object.entries(m.args)) {
      const p = input.params.get(arg)
      if (!p) { input.errors.push(`${w}.args: "${arg}" is not a parameter of this card`); continue }
      checkDynValue(v, `${w}.args["${arg}"]`, input, p)
    }
    if (m.fields !== undefined) targetList(m.fields, `${w}.fields`, input)
    if (m.when !== undefined) checkExpr(m.when, `${w}.when`, input)
  })
}

function checkSamplingBlock(b: Record<string, unknown>, where: string, input: LogicInput): void {
  if (!isObj(b.map) || Object.keys(b.map).length === 0) { input.errors.push(`${where}.map: required, e.g. { "temperature": "--temp", "topP": "--top-p" }`); return }
  for (const [key, arg] of Object.entries(b.map)) {
    if (!(SAMPLING_KEYS as readonly string[]).includes(key)) { input.errors.push(`${where}.map: "${key}" is not a sampling value (${SAMPLING_KEYS.join(', ')})`); continue }
    blockParam(arg, ['number'], `${where}.map.${key}`, input)
  }
}

function checkBlocks(raw: unknown, input: LogicInput, hasMemory: boolean): CardBlock[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) { input.errors.push('params.blocks: must be a list'); return undefined }
  const out: CardBlock[] = []
  const ids = new Set<string>()
  raw.forEach((b, i) => {
    const where = `params.blocks[${i}]`
    if (!isObj(b)) { input.errors.push(`${where}: must be an object`); return }
    if (!isStr(b.id) || !/^[A-Za-z0-9._-]+$/.test(b.id)) { input.errors.push(`${where}.id: required, letters, digits, ".", "_" or "-"`); return }
    if (ids.has(b.id)) { input.errors.push(`${where}.id: "${b.id}" is used twice`); return }
    ids.add(b.id)
    if (typeof b.kind !== 'string' || !BLOCK_KINDS.includes(b.kind as BlockKind)) { input.errors.push(`${where}.kind: must be one of ${BLOCK_KINDS.join(', ')}`); return }
    const kind = b.kind as BlockKind
    const known = ['id', 'kind', 'section', 'at', 'when', 'common']
    if (kind === 'banner') known.push('tone', 'text')
    if (kind === 'stat') known.push('label', 'value')
    if (kind === 'group') known.push('label', 'enabledBy', 'commands')
    if (kind === 'divider' || kind === 'estimate') known.push('label')
    if (kind === 'context') known.push('label', 'arg', 'ladder', 'checks', 'note', 'auto', 'title', 'keywords')
    if (kind === 'mmproj') known.push('label', 'arg', 'fields', 'auto', 'offload', 'device', 'title', 'keywords')
    if (kind === 'speculation') known.push('label', 'methods', 'arg', 'files', 'offLabel', 'offDescription', 'auto', 'title', 'keywords')
    if (kind === 'sampling') known.push('label', 'map', 'title', 'keywords')
    if (kind === 'server') known.push('label', 'host', 'apiKey', 'title', 'keywords')
    if (kind === 'moe') known.push('label', 'active', 'cpu', 'gpuLayers', 'title', 'keywords')
    if (kind === 'override') known.push('label', 'key', 'control', 'row', 'note', 'on', 'off', 'initial', 'choices', 'texts', 'drops', 'title', 'keywords')
    if (kind === 'chatTemplate') known.push('label', 'arg', 'template', 'file', 'preserve', 'title', 'keywords')
    if (kind === 'reasoning') known.push('label', 'arg', 'message', 'start', 'top', 'title', 'keywords')
    for (const k of Object.keys(b)) if (!known.includes(k)) input.warnings.push(`${where}: unknown key "${k}" is ignored`)
    if (b.section !== undefined && !(typeof b.section === 'string' && input.categories.includes(b.section))) input.errors.push(`${where}.section: "${String(b.section)}" is not a category or a section of the card`)
    if (b.at !== undefined) {
      const okAt = b.at === 'start' || b.at === 'end' || (isObj(b.at) && typeof b.at.after === 'string' && input.params.has(b.at.after))
      if (!okAt) input.errors.push(`${where}.at: must be "start", "end" or { "after": "<arg of a parameter>" }`)
    }
    if (b.when !== undefined) checkExpr(b.when, `${where}.when`, input)
    if (b.tone !== undefined && !CARD_TONES.includes(b.tone as CardTone)) input.errors.push(`${where}.tone: must be one of ${CARD_TONES.join(', ')}`)
    if (kind === 'banner') checkText(b.text, `${where}.text`, input)
    if (kind === 'stat') {
      if (!isStr(b.label)) input.errors.push(`${where}.label: required`)
      checkExpr(b.value, `${where}.value`, input)
    }
    if (kind === 'group') {
      if (!isStr(b.label)) input.errors.push(`${where}.label: required`)
      const sw = typeof b.enabledBy === 'string' ? input.params.get(b.enabledBy) : undefined
      if (!sw) input.errors.push(`${where}.enabledBy: must name a boolean parameter`)
      else if (sw.type !== 'boolean') input.errors.push(`${where}.enabledBy: "${sw.arg}" is not a boolean`)
      targetList(b.commands, `${where}.commands`, input)
    }
    if (kind === 'estimate' && !hasMemory) input.errors.push(`${where}: an "estimate" block needs "memory" on the card`)
    if (b.common !== undefined && typeof b.common !== 'boolean') input.errors.push(`${where}.common: must be true or false`)
    if (kind === 'context') checkContextBlock(b, where, input)
    if (kind === 'mmproj') checkMmprojBlock(b, where, input)
    if (kind === 'speculation') checkSpeculationBlock(b, where, input)
    if (kind === 'sampling') checkSamplingBlock(b, where, input)
    if (kind === 'override') checkOverrideBlock(b, where, input)
    if (kind === 'moe') checkMoeBlock(b, where, input)
    if (kind === 'server') { blockParam(b.host, ['string', 'text'], `${where}.host`, input); blockParam(b.apiKey, ['string', 'text'], `${where}.apiKey`, input) }
    if (kind === 'chatTemplate') checkChatTemplateBlock(b, where, input)
    if (kind === 'reasoning') checkReasoningBlock(b, where, input)
    out.push(b as unknown as CardBlock)
  })
  return out
}

function checkPresets(raw: unknown, input: LogicInput): CardPreset[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) { input.errors.push('params.presets: must be a list'); return undefined }
  const out: CardPreset[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  raw.forEach((p, i) => {
    const where = `params.presets[${i}]`
    if (!isObj(p)) { input.errors.push(`${where}: must be an object`); return }
    for (const k of Object.keys(p)) if (!['id', 'name', 'description', 'args', 'mode', 'role', 'extends', 'keep'].includes(k)) input.warnings.push(`${where}: unknown key "${k}" is ignored`)
    if (!isStr(p.id) || !/^[A-Za-z0-9._-]+$/.test(p.id)) { input.errors.push(`${where}.id: required, letters, digits, ".", "_" or "-"`); return }
    if (ids.has(p.id)) input.errors.push(`${where}.id: "${p.id}" is used twice`)
    ids.add(p.id)
    if (!isStr(p.name)) input.errors.push(`${where}.name: required`)
    else if (names.has(p.name.toLowerCase())) input.errors.push(`${where}.name: "${p.name}" is used twice`)
    else names.add(p.name.toLowerCase())
    if (p.mode !== undefined && p.mode !== 'merge' && p.mode !== 'replace') input.errors.push(`${where}.mode: must be "merge" or "replace"`)
    if (p.role !== undefined) {
      if (typeof p.role !== 'string' || !(PRESET_ROLES as string[]).includes(p.role)) input.errors.push(`${where}.role: must be one of ${PRESET_ROLES.join(', ')}`)
      else if (out.some(o => o.role === p.role)) input.errors.push(`${where}.role: "${p.role}" is used twice`)
    }
    if (p.extends !== undefined) {
      if (typeof p.extends !== 'string' || !out.some(o => o.id === p.extends)) input.errors.push(`${where}.extends: must be the id of a preset listed before this one`)
    }
    if (p.keep !== undefined) {
      if (p.mode !== 'replace') input.warnings.push(`${where}.keep: only matters with mode "replace"`)
      if (!Array.isArray(p.keep) || !p.keep.every(x => typeof x === 'string')) input.errors.push(`${where}.keep: must be a list of flags and "category:<name>"`)
      else for (const k of p.keep as string[]) {
        if (k.startsWith('category:')) { if (!input.categories.includes(k.slice(9))) input.errors.push(`${where}.keep: "${k}" is not a category of this card`) }
        else if (!input.params.has(k)) input.errors.push(`${where}.keep: "${k}" is not a parameter of this card`)
      }
    }
    if (!isObj(p.args)) input.errors.push(`${where}.args: must map parameter args to values`)
    else for (const [arg, v] of Object.entries(p.args)) {
      const param = input.params.get(arg)
      // The app's own editors keep bookkeeping ("__autoCtxFill") that no flag stands for; their cards may set it.
      if (!param && arg.startsWith('__') && typeof input.raw.native === 'string') { checkDynValue(v, `${where}.args["${arg}"]`, input); continue }
      if (!param) { input.errors.push(`${where}.args: "${arg}" is not a parameter of this card`); continue }
      checkDynValue(v, `${where}.args["${arg}"]`, input, param)
    }
    out.push(p as unknown as CardPreset)
  })
  return out
}

const OVERRIDE_TYPES = ['boolean', 'number', 'string', 'select']

function checkOverrides(raw: unknown, input: LogicInput): CardOverrides | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw)) { input.errors.push('overrides: must be an object'); return undefined }
  for (const k of Object.keys(raw)) if (!['sections', 'global'].includes(k)) input.warnings.push(`overrides: unknown key "${k}" is ignored`)
  const out: CardOverrides = {}
  if (raw.sections !== undefined) {
    if (!Array.isArray(raw.sections)) input.errors.push('overrides.sections: must be a list')
    else {
      const sectionIds = new Set<string>()
      const fieldIds = new Set<string>()
      out.sections = []
      raw.sections.forEach((s, i) => {
        const where = `overrides.sections[${i}]`
        if (!isObj(s) || !isStr(s.id) || !isStr(s.title)) { input.errors.push(`${where}: needs "id" and "title"`); return }
        if (sectionIds.has(s.id)) input.errors.push(`${where}.id: "${s.id}" is used twice`)
        sectionIds.add(s.id)
        if (!Array.isArray(s.fields) || s.fields.length === 0) { input.errors.push(`${where}.fields: must be a list`); return }
        const fields: OverrideField[] = []
        s.fields.forEach((f, j) => {
          const fw = `${where}.fields[${j}]`
          if (!isObj(f) || !isStr(f.id) || !isStr(f.label)) { input.errors.push(`${fw}: needs "id" and "label"`); return }
          if (fieldIds.has(f.id)) input.errors.push(`${fw}.id: "${f.id}" is used twice`)
          fieldIds.add(f.id)
          if (typeof f.type !== 'string' || !OVERRIDE_TYPES.includes(f.type)) { input.errors.push(`${fw}.type: must be one of ${OVERRIDE_TYPES.join(', ')}`); return }
          if (f.type === 'select' && (!Array.isArray(f.options) || f.options.length === 0 || f.options.some(o => typeof o !== 'string'))) input.errors.push(`${fw}: a select needs a list of string "options"`)
          if (f.applyTo !== undefined) {
            if (typeof f.applyTo !== 'string' || !input.params.get(f.applyTo)) input.errors.push(`${fw}.applyTo: must name a parameter of this card`)
          } else if (f.default === undefined || typeof f.default !== f.type) {
            input.errors.push(`${fw}: a field without \"applyTo\" is a setting for the card's expressions and needs a \"default\" of its type`)
          }
          if (f.widget !== undefined && (f.widget !== 'slider' || f.type !== 'number' || typeof f.min !== 'number' || typeof f.max !== 'number')) input.errors.push(`${fw}.widget: only \"slider\" on a number that has \"min\" and \"max\"`)
          if (f.step !== undefined && (typeof f.step !== 'number' || !(f.step > 0))) input.errors.push(`${fw}.step: must be a number above 0`)
          if (f.value !== undefined) checkExpr(f.value, `${fw}.value`, input)
          fields.push(f as unknown as OverrideField)
        })
        out.sections!.push({ id: s.id, title: s.title, icon: typeof s.icon === 'string' ? s.icon : undefined, fields })
      })
    }
  }
  if (raw.global !== undefined) {
    if (!isObj(raw.global)) input.errors.push('overrides.global: must map a global setting to a parameter')
    else {
      out.global = {}
      for (const [k, v] of Object.entries(raw.global)) {
        if (!(GLOBAL_OVERRIDE_KEYS as readonly string[]).includes(k)) input.errors.push(`overrides.global: unknown setting "${k}" (use ${GLOBAL_OVERRIDE_KEYS.join(', ')})`)
        else if (typeof v !== 'string' || !input.params.has(v)) input.errors.push(`overrides.global.${k}: must name a parameter of this card`)
        else out.global[k as GlobalOverrideKey] = v
      }
    }
  }
  return out
}

function checkHttp(raw: unknown, where: string, input: LogicInput): CardHttpSpec | undefined {
  if (!isObj(raw) || !isStr(raw.path) || !raw.path.startsWith('/')) { input.errors.push(`${where}.path: required, a path starting with "/"`); return undefined }
  if (raw.method !== undefined && !['POST', 'PUT', 'GET'].includes(raw.method as string)) input.errors.push(`${where}.method: must be POST, PUT or GET`)
  if (raw.body !== undefined && (!isObj(raw.body) || Object.values(raw.body).some(v => !['string', 'number', 'boolean'].includes(typeof v)))) input.errors.push(`${where}.body: must map names to text, numbers or booleans`)
  for (const k of Object.keys(raw)) if (!['method', 'path', 'body'].includes(k)) input.warnings.push(`${where}: unknown key "${k}" is ignored`)
  return raw as unknown as CardHttpSpec
}

function checkCheckpoints(raw: unknown, input: LogicInput): CardCheckpoints | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw)) { input.errors.push('checkpoints: must be an object'); return undefined }
  for (const k of Object.keys(raw)) if (!['enable', 'save', 'restore', 'automatic', 'also'].includes(k)) input.warnings.push(`checkpoints: unknown key "${k}" is ignored`)
  const out: CardCheckpoints = {}
  if (raw.enable !== undefined) {
    if (!isObj(raw.enable) || !isStr(raw.enable.arg) || !raw.enable.arg.startsWith('-')) input.errors.push('checkpoints.enable.arg: required, a flag')
    else {
      if (raw.enable.directory !== undefined && typeof raw.enable.directory !== 'boolean') input.errors.push('checkpoints.enable.directory: must be a boolean')
      if (raw.enable.directory === true && raw.automatic !== true) input.errors.push('checkpoints.enable.directory: requires "automatic"')
      out.enable = { arg: raw.enable.arg, ...(typeof raw.enable.value === 'string' ? { value: raw.enable.value } : {}), ...(raw.enable.directory === true ? { directory: true } : {}) }
    }
  }
  for (const k of ['save', 'restore'] as const) if (raw[k] !== undefined) out[k] = checkHttp(raw[k], `checkpoints.${k}`, input)
  if (raw.automatic === true) {
    out.automatic = true
    if (!out.enable) input.errors.push('checkpoints.enable: required with "automatic"')
  } else if (!out.save && !out.restore) input.errors.push('checkpoints: needs "save" and/or "restore", or "automatic"')
  if (raw.also !== undefined) {
    if (!isObj(raw.also) || Object.entries(raw.also).some(([k, v]) => !input.params.has(k) || (typeof v !== 'number' && typeof v !== 'string'))) input.errors.push('checkpoints.also: must map parameters of this card to values')
    else out.also = raw.also as Record<string, number | string>
  }
  for (const spec of [out.save, out.restore]) {
    if (!spec) continue
    const text = JSON.stringify([spec.path, spec.body ?? {}])
    for (const m of text.matchAll(/\{([A-Za-z]+)\}/g)) if (!['filename', 'checkpointDir'].includes(m[1])) input.errors.push(`checkpoints: unknown placeholder {${m[1]}} (use {filename}, {checkpointDir})`)
  }
  return out
}

function checkMemory(raw: unknown, input: LogicInput): CardMemory | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw) || (raw.estimator !== 'llama' && raw.estimator !== 'radiance')) { input.errors.push('memory.estimator: must be "llama" or "radiance"'); return undefined }
  // The radiance estimator reads Radiance's own flags, so there is nothing to map.
  if (raw.estimator === 'radiance') return { estimator: 'radiance', map: {} }
  for (const k of Object.keys(raw)) if (!['estimator', 'map'].includes(k)) input.warnings.push(`memory: unknown key "${k}" is ignored`)
  const map: CardMemory['map'] = {}
  if (!isObj(raw.map)) input.errors.push('memory.map: must map estimator inputs to parameters')
  else for (const [k, v] of Object.entries(raw.map)) {
    if (!(MEMORY_FIELDS as readonly string[]).includes(k)) input.errors.push(`memory.map: unknown input "${k}" (use ${MEMORY_FIELDS.join(', ')})`)
    else if (typeof v !== 'string' || !input.params.has(v)) input.errors.push(`memory.map.${k}: "${String(v)}" is not a parameter of this card`)
    else map[k as MemoryField] = v
  }
  return { estimator: 'llama', map }
}

export function checkCardLogic(input: LogicInput): CardLogic {
  const { raw } = input
  const paramsRaw = isObj(raw.params) ? raw.params : {}
  for (const k of Object.keys(paramsRaw)) if (!['categories', 'rules', 'blocks', 'presets', 'chrome', 'sections', 'hidden'].includes(k)) input.warnings.push(`params: unknown key "${k}" is ignored`)
  const memory = checkMemory(raw.memory, input)
  const sections = checkSections(paramsRaw.sections, input)
  return {
    rules: checkRules(paramsRaw.rules, input),
    blocks: checkBlocks(paramsRaw.blocks, sections ? { ...input, categories: [...input.categories, ...sections.map(d => d.key)] } : input, !!memory),
    presets: checkPresets(paramsRaw.presets, input),
    chrome: checkChrome(paramsRaw.chrome, input),
    sections,
    hidden: checkHidden(paramsRaw.hidden, input),
    overrides: checkOverrides(raw.overrides, input),
    checkpoints: checkCheckpoints(raw.checkpoints, input),
    memory
  }
}

// engine.source and engine.install: where an engine comes from and how it is made ready.
export function checkSource(raw: unknown, where: string, errors: string[], warnings: string[], allowPerOs = false): CardSource | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw) || !isStr(raw.repo) || !REPO_SLUG_RE.test(raw.repo.trim())) {
    errors.push(`${where}.repo: required, the GitHub repository as "owner/repo" (or "codeberg.org/owner/repo")`)
    return undefined
  }
  for (const k of Object.keys(raw)) if (!['repo', 'branch', ...(allowPerOs ? ['perOs'] : [])].includes(k)) warnings.push(`${where}: unknown key "${k}" is ignored`)
  if (raw.branch !== undefined && !(isStr(raw.branch) && !/\s/.test(raw.branch))) { errors.push(`${where}.branch: must be a branch name`); return undefined }
  if (allowPerOs && raw.perOs !== undefined && typeof raw.perOs !== 'boolean') { errors.push(`${where}.perOs: must be true or false`); return undefined }
  return { repo: raw.repo.trim(), ...(isStr(raw.branch) ? { branch: raw.branch.trim() } : {}), ...(allowPerOs && raw.perOs === true ? { perOs: true } : {}) }
}

const RELEASE_PLATFORMS = ['windows', 'macos', 'linux', 'default']

export function checkRelease(raw: unknown, hasSource: boolean, errors: string[], warnings: string[]): CardRelease | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw) || !isObj(raw.assets) || Object.keys(raw.assets).length === 0) {
    errors.push('release.assets: must map a platform (windows, macos, linux, default) to a pattern for the asset name')
    return undefined
  }
  if (!hasSource) errors.push('release: needs "source", the repository whose releases are read')
  for (const k of Object.keys(raw)) if (k !== 'assets') warnings.push(`release: unknown key "${k}" is ignored`)
  const assets: CardRelease['assets'] = {}
  for (const [platform, value] of Object.entries(raw.assets)) {
    const where = `release.assets.${platform}`
    if (!RELEASE_PLATFORMS.includes(platform)) { errors.push(`${where}: unknown platform (use ${RELEASE_PLATFORMS.join(', ')})`); continue }
    const list = Array.isArray(value) ? value : [value]
    if (list.length === 0 || list.some(x => !isStr(x))) { errors.push(`${where}: must be a pattern, or a list of patterns, for the asset name`); continue }
    for (const pattern of list as string[]) {
      try { new RegExp(pattern, 'i') } catch { errors.push(`${where}: "${pattern}" is not a valid regular expression`) }
    }
    assets[platform as keyof CardRelease['assets']] = list as string[]
  }
  return Object.keys(assets).length > 0 ? { assets } : undefined
}

export function checkInstall(raw: unknown, errors: string[], warnings: string[]): CardInstall | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw) || !Array.isArray(raw.steps) || raw.steps.length === 0) { errors.push('install.steps: must be a list of steps'); return undefined }
  for (const k of Object.keys(raw)) if (!['steps', 'tools'].includes(k)) warnings.push(`install: unknown key "${k}" is ignored`)
  let tools: ToolId[] | undefined
  if (raw.tools !== undefined) {
    if (!Array.isArray(raw.tools) || raw.tools.some(t => typeof t !== 'string' || !Object.prototype.hasOwnProperty.call(TOOL_LABELS, t))) {
      errors.push('install.tools: must be a list of known build tools')
    } else tools = raw.tools as ToolId[]
  }
  const steps: CardInstallStep[] = []
  raw.steps.forEach((s, i) => {
    const where = `install.steps[${i}]`
    if (!isObj(s) || !Array.isArray(s.run) || s.run.length === 0 || s.run.some(x => typeof x !== 'string' || x === '')) { errors.push(`${where}.run: must be a program and its arguments, as a list of strings`); return }
    for (const k of Object.keys(s)) if (!['run', 'platform'].includes(k)) warnings.push(`${where}: unknown key "${k}" is ignored`)
    if (s.platform !== undefined && (!Array.isArray(s.platform) || s.platform.some(p => !['windows', 'macos', 'linux'].includes(p as string)))) errors.push(`${where}.platform: must list windows, macos and/or linux`)
    for (const t of s.run as string[]) for (const m of t.matchAll(/\{([A-Za-z]+)\}/g)) if (m[1] !== 'engineDir') errors.push(`${where}.run: unknown placeholder {${m[1]}} (use {engineDir})`)
    steps.push(s as unknown as CardInstallStep)
  })
  return { steps, ...(tools ? { tools } : {}) }
}
