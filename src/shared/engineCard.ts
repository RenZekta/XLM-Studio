// Engine cards: a JSON file that describes an HTTP-serving engine well enough
// for XLM Studio to list, configure, launch and stop it. A card holds data
// only, so it is validated once on load and nothing in it can run code.
// Kept free of Node and React so the main process, the renderer and
// scripts/engine-card-verify.js all read it the same way.

import { repoHost } from './repoSlug'
import type { CommandCategory, CommandParam, CommandsSchema, NativeSectionDef } from './types'
import type { EngineDef } from './engines'
import { isBuiltinEngine } from './engines'
import { exprRefs, parseExpr, type Ast } from './cardExpr'
import { emptyCardContext, type CardContext } from './cardContext'
import {
  checkCardLogic, nativeLayoutOf, checkInstall, checkRelease, checkSource,
  type CardBlock, type CardChrome, type CardCheckpoints, type CardInstall, type CardMemory, type CardOverrides, type CardPreset, type CardRelease, type CardRule, type CardSource
} from './cardLogic'
import { cardParamTokens, resolveCard, type ResolvedCard } from './cardRules'
import { CUSTOM_ARGS_KEY, customArgsLaunchTokens } from './customArgs'

export const CARD_VERSION = 1

export type CardPlatform = 'windows' | 'macos' | 'linux' | 'default'
export type CardSdkKind = 'rocm' | 'cuda'
export type CardSdkMin = string | Partial<Record<CardSdkKind, string>>
export type CardOs = 'windows' | 'macos' | 'linux'
export const CARD_OSES: CardOs[] = ['windows', 'macos', 'linux']

// The parameter schema an engine's editor lists: the card's parameters. The card of a built-in
// engine also describes what its editor adds (internal switches the editor keeps in its own
// state); they are not parameters of the engine, so they are not listed as such.
export function engineCommandsSchema(card: Pick<EngineCard, 'cardVersion' | 'params' | 'native'>): CommandsSchema {
  const categories: CommandCategory[] = JSON.parse(JSON.stringify(card.params?.categories ?? []))
  if (card.native !== undefined) for (const c of categories) c.commands = c.commands.filter(x => !x.internal)
  return { version: `card-${card.cardVersion}`, categories, ...(card.native !== undefined ? { layout: nativeLayoutOf(card) } : {}) }
}

export interface CardReady {
  // Regular expression tested against each line the engine prints.
  log?: string
  // Path polled on the engine's port until it answers 200.
  http?: string
}

// Prometheus text the Performance view can chart. `prometheus` reads llama.cpp's metric
// names; `ares` reads the names Ares serves (shared/aresMetrics.ts translates them).
export interface CardMetrics {
  path?: string
  format: 'prometheus' | 'ares' | 'basalt' | 'none'
}

export type CardFile = string | string[]

// Which files identify an engine, so the app can tell a folder (an install, a clone) or a
// GitHub repository that holds it from one that does not. Every entry must be found; an
// entry that is a list is met by any one of its files.
export interface CardDetect {
  // In an engine's folder, at any depth ("*" matches within one name).
  files: CardFile[]
  // In a repository, as paths from its root (no "*"); `files` when left out.
  repo?: CardFile[]
  // Folders besides the root where the repository's files may sit (Strata keeps them in terminal/).
  roots?: string[]
}

// For an engine that reads its settings from a file: the launch's `--flag value` words are written to one, and the
// launcher gets `flag FILE` instead. Flags in `serverKeys` go under `server:`, the others under the model's entry.
export interface CardConfigFile {
  format: 'yaml'
  flag: string
  serverKeys?: string[]
  // Keys of `server:` written when the launch names none.
  defaults?: Record<string, string>
}

export interface CardLaunch {
  // Launcher, relative to the engine folder: a file, or a list of candidates
  // of which the first that exists is used ("*" matches within one name), or
  // one of those per platform.
  file: CardFile | Partial<Record<CardPlatform, CardFile>>
  // A string is one argument. An array is a group that is left out when any
  // placeholder in it has no value (["--api-key", "{apiKey}"]).
  argv: Array<string | string[]>
  env?: Record<string, string>
  ready?: CardReady
  stop?: { graceMs?: number }
  metrics?: CardMetrics
  probe?: CardProbe
  configFile?: CardConfigFile
}

// Something the app asks the installed engine, to know what this build can do. The launcher is run with
// `argv` (no model, port or placeholder: it answers and exits) and its output is read as JSON.
export interface CardProbe {
  argv: string[]
  // Where in the JSON the list of `general.architecture` names is: a key, or keys joined by dots.
  architectures?: string
}

export interface CardParams {
  categories: CommandCategory[]
  rules?: CardRule[]
  blocks?: CardBlock[]
  presets?: CardPreset[]
  // Only in the card of an engine the app draws itself: the widgets above its sections.
  chrome?: CardChrome
  sections?: NativeSectionDef[]
  hidden?: string[]
}

export interface EngineCard {
  cardVersion: number
  id: string
  label: string
  description?: string
  // Which engine a new Template gets when several run its model: the highest number. An engine
  // above 0 is preferred over the generic ones (priority 0) for the models it says it runs.
  priority?: number
  // The path of the engine's own chat page on its server ("/"). Left out, the engine has none.
  chatPath?: string
  // `platforms`: the systems the engine runs on; left out, all of them.
  // `detect`: which files say a folder or a repository is this engine. Required: the
  // app places an engine by it, and refuses one no card can place.
  // `sdk`: the SDKs the engine is built and run with, "rocm", "cuda", or a list of both. The app then runs the
  // install steps and the engine with their compilers and libraries (its own SDKs, else ones on the system), as it
  // does for the builds it makes itself, and says so in the install log when it finds none.
  // `sdkMin`: the oldest release of an SDK the engine builds with ("13.0"), or a map of SDK names to versions. A
  // toolkit older than it is not used, and where the app can install one (CUDA on Linux and Windows) it installs a
  // new one when none fits.
  // `modelExtensions`: the file extensions of the models the engine runs, for an engine that
  // runs a format of its own (Basalt's ".basalt"). Left out, the engine takes GGUF files
  // like llama.cpp. With it the engine is offered only for such files, and such files only to it.
  engine: { folder: string; platforms?: CardOs[]; detect: CardDetect; modelExtensions?: string[]; architectures?: string[]; sdk?: CardSdkKind | CardSdkKind[]; sdkMin?: CardSdkMin }
  // Only in the cards shipped for the app's own engines: what the app does itself
  // for this engine, which no card can describe. Such a card feeds the parameter list.
  native?: string
  // Where the engine's code comes from and how it is made ready. XLM Studio
  // clones the repository into the engine folder and runs the steps there.
  source?: CardSource
  install?: CardInstall
  // Prebuilt downloads from the releases of `source`, as an alternative to
  // building it. Without it the engine is only built.
  release?: CardRelease
  launch: CardLaunch
  params?: CardParams
  overrides?: CardOverrides
  checkpoints?: CardCheckpoints
  memory?: CardMemory
}

export function cardSdkKinds(sdk: EngineCard['engine']['sdk']): CardSdkKind[] {
  return Array.isArray(sdk) ? sdk : sdk ? [sdk] : []
}

export function cardSdkMin(min: EngineCard['engine']['sdkMin'], kind: CardSdkKind): string | undefined {
  return typeof min === 'string' ? min : min?.[kind]
}

// A card for a llama.cpp fork. XLM Studio already clones, builds, launches and
// configures llama.cpp, so the card only names the fork and lists the
// parameters that fork adds. It becomes an Engine Tracker entry; there is no
// launcher, no folder and no script.
export interface ForkCard {
  cardVersion: number
  id: string
  label: string
  description?: string
  extends: 'llama.cpp'
  source: { repo: string; branch?: string }
  params?: { categories: CommandCategory[] }
  // Replaces the option list of a built-in select, by its arg.
  defaultOptions?: Record<string, string[]>
}

export const CARD_PLACEHOLDERS = ['model', 'modelDir', 'port', 'host', 'apiKey', 'engineDir', 'name', 'params'] as const
const PLACEHOLDER_RE = /\{([A-Za-z]+)\}/g

export const DEFAULT_READY: CardReady = { http: '/v1/models' }

const PARAM_TYPES = ['boolean', 'number', 'string', 'select', 'text']
const WIDGET_TYPES: Record<string, string[]> = {
  slider: ['number', 'string'], segmented: ['select'], tristate: ['boolean'], password: ['string', 'text'], textarea: ['text', 'string'],
  file: ['string', 'text'], folder: ['string', 'text'], list: ['string', 'text'], keyvalue: ['text', 'string']
}
const DYNAMIC_FIELDS = ['label', 'description', 'default', 'min', 'max']
const SLIDER_SCALES = ['linear', 'ladder']
const METRIC_FORMATS = ['prometheus', 'ares', 'basalt', 'none']
const PLATFORMS = ['windows', 'macos', 'linux', 'default']
const RESERVED_FOLDERS = new Set(['strata-data'])

export interface CardValidation {
  card: EngineCard | null
  // Set instead of `card` when the file is a fork card.
  fork?: ForkCard | null
  errors: string[]
  warnings: string[]
}

const refsOf = (ast: Ast): string[] => exprRefs(ast).args
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

function placeholdersOf(text: string): string[] {
  return Array.from(text.matchAll(PLACEHOLDER_RE), m => m[1])
}

function relativeFileProblem(file: string): string | null {
  if (/^([a-zA-Z]:|[\\/])/.test(file)) return 'must be relative to the engine folder'
  if (file.split(/[\\/]/).some(part => part === '..')) return 'must stay inside the engine folder'
  return null
}

function unknownKeys(obj: Record<string, unknown>, known: string[], where: string, warnings: string[]): void {
  for (const k of Object.keys(obj)) if (!known.includes(k)) warnings.push(`${where}: unknown key "${k}" is ignored`)
}

function checkArgvToken(token: string, where: string, errors: string[], allowParams: boolean): void {
  for (const name of placeholdersOf(token)) {
    if (!(CARD_PLACEHOLDERS as readonly string[]).includes(name)) errors.push(`${where}: unknown placeholder {${name}} (use ${CARD_PLACEHOLDERS.map(p => `{${p}}`).join(', ')})`)
    else if (name === 'params' && !(allowParams && token === '{params}')) errors.push(`${where}: {params} must be an argument on its own`)
  }
}

interface PendingExpr { where: string; src: string }

// Moves { "expr": "..." } values out of a parameter into `exprs`, leaving the
// static fields for the editor to use when nothing is computed.
function takeExprs(q: Record<string, unknown>, where: string, errors: string[], pending: PendingExpr[]): Record<string, string> {
  const exprs: Record<string, string> = {}
  const take = (key: string, into: string, from: Record<string, unknown>) => {
    const v = from[key]
    if (!isObj(v) || !('expr' in v)) return
    delete from[key]
    if (typeof v.expr !== 'string') { errors.push(`${where}.${key}: "expr" must be a string`); return }
    const parsed = parseExpr(v.expr)
    if ('error' in parsed) errors.push(`${where}.${key}: ${parsed.error} (at ${parsed.at}) in "${v.expr}"`)
    else { exprs[into] = v.expr; pending.push({ where: `${where}.${key}`, src: v.expr }) }
  }
  for (const k of DYNAMIC_FIELDS) take(k, k, q)
  take('emit', 'emit', q)
  if (isObj(q.slider)) {
    const sl = { ...q.slider }
    take('min', 'min', sl)
    take('max', 'max', sl)
    q.slider = sl
  }
  return exprs
}

function checkParam(p: Record<string, unknown>, where: string, errors: string[], warnings: string[], pending: PendingExpr[]): CommandParam | null {
  const q: Record<string, unknown> = { ...p }
  const exprs = takeExprs(q, where, errors, pending)
  if (!isStr(q.label) && exprs.label === undefined) errors.push(`${where}: needs a "label"`)
  if (typeof q.type !== 'string' || !PARAM_TYPES.includes(q.type)) { errors.push(`${where}: "type" must be one of ${PARAM_TYPES.join(', ')}`); return null }
  const type = q.type
  if (isObj(q.options) || (q.options !== undefined && !Array.isArray(q.options))) errors.push(`${where}: "options" must be a list of strings; use "optionsBy" for options that depend on another parameter`)
  if (type === 'select' && q.optionsBy === undefined && (!Array.isArray(q.options) || q.options.length === 0 || q.options.some(o => typeof o !== 'string'))) errors.push(`${where}: a select needs a list of string "options"`)
  if (typeof q.min === 'number' && typeof q.max === 'number' && q.min > q.max) errors.push(`${where}: "min" is above "max"`)
  if (q.offArg !== undefined && type !== 'boolean') errors.push(`${where}: "offArg" is only for booleans`)
  if (q.format !== undefined && q.format !== 'space' && q.format !== 'equals') errors.push(`${where}: "format" must be "space" or "equals"`)

  const widget = q.widget
  if (widget !== undefined) {
    if (typeof widget !== 'string' || !(widget in WIDGET_TYPES)) errors.push(`${where}.widget: must be one of ${Object.keys(WIDGET_TYPES).join(', ')}`)
    else if (!WIDGET_TYPES[widget].includes(type)) errors.push(`${where}.widget: "${widget}" is for ${WIDGET_TYPES[widget].join(' or ')} parameters, not ${type}`)
    else if (widget === 'segmented' && Array.isArray(q.options) && q.options.length > 4) errors.push(`${where}.widget: "segmented" holds at most 4 options`)
    else if (widget === 'tristate' && q.offArg === undefined) errors.push(`${where}.widget: "tristate" needs "offArg"`)
  }
  if (q.slider !== undefined) {
    const sl = q.slider
    if (widget !== 'slider') errors.push(`${where}.slider: only for "widget": "slider"`)
    else if (!isObj(sl)) errors.push(`${where}.slider: must be an object`)
    else {
      unknownKeys(sl, ['min', 'max', 'step', 'scale', 'allowAuto', 'recommended', 'recommendedLabel'], `${where}.slider`, warnings)
      for (const k of ['min', 'max']) {
        if (sl[k] === undefined) continue
        if (typeof sl[k] === 'number') q[k] = sl[k]
        else errors.push(`${where}.slider.${k}: must be a number or { "expr": "..." }`)
      }
      delete sl.min
      delete sl.max
      if (sl.step !== undefined && !(typeof sl.step === 'number' && sl.step > 0)) errors.push(`${where}.slider.step: must be a positive number`)
      if (sl.scale !== undefined && !SLIDER_SCALES.includes(sl.scale as string)) errors.push(`${where}.slider.scale: must be one of ${SLIDER_SCALES.join(', ')}`)
    }
  }
  if (widget === 'slider') {
    const hasMin = typeof q.min === 'number' || exprs.min !== undefined
    const hasMax = typeof q.max === 'number' || exprs.max !== undefined
    if (!hasMin || !hasMax) errors.push(`${where}: a slider needs "slider.min" and "slider.max"`)
  }
  if ((q.repeat !== undefined || q.join !== undefined) && widget !== 'list' && widget !== 'keyvalue') errors.push(`${where}: "repeat" and "join" are for list and keyvalue widgets`)
  if (q.join !== undefined && typeof q.join !== 'string') errors.push(`${where}.join: must be a string`)
  if (q.valueMap !== undefined) {
    if (type !== 'select') errors.push(`${where}.valueMap: only for selects`)
    else if (!isObj(q.valueMap) || Object.values(q.valueMap).some(v => typeof v !== 'string')) errors.push(`${where}.valueMap: must map option values to strings`)
  }
  if (q.optionsBy !== undefined) {
    const ob = q.optionsBy
    if (type !== 'select') errors.push(`${where}.optionsBy: only for selects`)
    else if (!isObj(ob) || typeof ob.arg !== 'string' || !isObj(ob.map) || Object.values(ob.map).some(v => !Array.isArray(v) || v.some(x => typeof x !== 'string'))) errors.push(`${where}.optionsBy: needs "arg" and a "map" from its values to lists of options`)
  }
  if (q.internal !== undefined) {
    if (typeof q.internal !== 'boolean') errors.push(`${where}.internal: must be true or false`)
    else if (q.internal && (q.offArg !== undefined || q.format !== undefined || exprs.emit !== undefined)) errors.push(`${where}: an internal parameter is never sent, so it cannot have "offArg", "format" or "emit"`)
  }
  if (q.common !== undefined && typeof q.common !== 'boolean') errors.push(`${where}.common: must be true or false`)
  const keys = ['arg', 'short', 'aliases', 'label', 'description', 'type', 'default', 'options', 'min', 'max', 'placeholder', 'env', 'deprecated', 'requireValue', 'emptyLabel', 'optionLabels', 'offArg', 'format', 'widget', 'slider', 'internal', 'common', 'repeat', 'join', 'valueMap', 'optionsBy', 'icon']
  for (const k of Object.keys(q)) if (!keys.includes(k)) warnings.push(`${where}: unknown key "${k}" is ignored`)
  return {
    ...(q as unknown as CommandParam),
    label: typeof q.label === 'string' ? q.label : String(exprs.label ?? q.arg),
    description: typeof q.description === 'string' ? q.description : '',
    ...(Object.keys(exprs).length > 0 ? { exprs } : {})
  }
}

function checkParams(raw: unknown, errors: string[], warnings: string[], allowLogic: boolean): { params: { categories: CommandCategory[] }; declared: Map<string, CommandParam>; pending: PendingExpr[] } | undefined {
  if (!isObj(raw)) { errors.push('params: must be an object with a "categories" list'); return undefined }
  if (!allowLogic) unknownKeys(raw, ['categories'], 'params', warnings)
  if (!Array.isArray(raw.categories)) { errors.push('params.categories: must be a list'); return undefined }
  const declared = new Map<string, CommandParam>()
  const pending: PendingExpr[] = []
  const categories: CommandCategory[] = []
  raw.categories.forEach((c, ci) => {
    const at = `params.categories[${ci}]`
    if (!isObj(c) || !isStr(c.name)) { errors.push(`${at}: needs a "name"`); return }
    if (!Array.isArray(c.commands)) { errors.push(`${at}.commands: must be a list`); return }
    const commands: CommandParam[] = []
    c.commands.forEach((p, pi) => {
      const where = `${at}.commands[${pi}]`
      if (!isObj(p) || !isStr(p.arg)) { errors.push(`${where}: needs an "arg"`); return }
      if (declared.has(p.arg)) { errors.push(`${where}: "${p.arg}" is listed twice`); return }
      if (p.arg.startsWith('__')) errors.push(`${where}: "${p.arg}" is reserved for internal settings`)
      const param = checkParam(p, where, errors, warnings, pending)
      if (!param) { declared.set(p.arg, { arg: p.arg, label: p.arg, description: '', type: 'string' }); return }
      declared.set(p.arg, param)
      commands.push(param)
    })
    categories.push({ name: c.name, icon: typeof c.icon === 'string' ? c.icon : 'Sliders', commands })
  })
  return { params: { categories }, declared, pending }
}

// References between parameters, once every parameter is known.
function checkParamRefs(declared: Map<string, CommandParam>, pending: PendingExpr[], errors: string[]): void {
  for (const { where, src } of pending) {
    const parsed = parseExpr(src)
    if (!('ast' in parsed)) continue
    for (const a of refsOf(parsed.ast)) if (!declared.has(a)) errors.push(`${where}: "${a}" is not a parameter of this card`)
  }
  for (const p of declared.values()) {
    if (!p.optionsBy) continue
    const dep = declared.get(p.optionsBy.arg)
    if (!dep) errors.push(`${p.arg}.optionsBy: "${p.optionsBy.arg}" is not a parameter of this card`)
    else if (dep.arg === p.arg) errors.push(`${p.arg}.optionsBy: a select cannot depend on itself`)
    else if (dep.type !== 'select') errors.push(`${p.arg}.optionsBy: "${dep.arg}" is not a select`)
  }
}

function checkIdentity(raw: Record<string, unknown>, errors: string[], native = false): void {
  if (typeof raw.cardVersion !== 'number') errors.push('cardVersion: required, a number (currently 1)')
  else if (raw.cardVersion > CARD_VERSION) errors.push(`cardVersion ${raw.cardVersion} was made for a newer XLM Studio`)
  else if (raw.cardVersion < 1) errors.push('cardVersion: must be 1 or higher')

  if (!isStr(raw.id) || !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(raw.id)) errors.push('id: required, lowercase letters, digits, ".", "_" or "-", up to 40 characters')
  else if (isBuiltinEngine(raw.id) && !native) errors.push(`id: "${raw.id}" is a built-in engine`)
  if (!isStr(raw.label)) errors.push('label: required, the name shown in the app')
}

function validateForkCard(raw: Record<string, unknown>): CardValidation {
  const errors: string[] = []
  const warnings: string[] = []
  unknownKeys(raw, ['cardVersion', 'id', 'label', 'description', 'extends', 'source', 'params', 'defaultOptions', 'engine', 'launch'], 'card', warnings)
  checkIdentity(raw, errors)
  if (raw.extends !== 'llama.cpp') errors.push('extends: only "llama.cpp" is supported')
  for (const k of ['engine', 'launch']) {
    if (raw[k] !== undefined) errors.push(`${k}: a fork card has none. XLM Studio builds and launches llama.cpp forks itself; remove it`)
  }
  let source: ForkCard['source'] | null = null
  if (!isObj(raw.source) || !isStr(raw.source.repo) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw.source.repo.trim())) {
    errors.push('source.repo: required, the GitHub repository as "owner/repo"')
  } else {
    unknownKeys(raw.source, ['repo', 'branch'], 'source', warnings)
    if (raw.source.branch !== undefined && !(isStr(raw.source.branch) && !/\s/.test(raw.source.branch))) errors.push('source.branch: must be a branch name')
    else source = { repo: raw.source.repo.trim(), ...(isStr(raw.source.branch) ? { branch: raw.source.branch.trim() } : {}) }
  }
  const checked = raw.params === undefined ? undefined : checkParams(raw.params, errors, warnings, false)
  const params = checked?.params
  let defaultOptions: Record<string, string[]> | undefined
  if (raw.defaultOptions !== undefined) {
    if (!isObj(raw.defaultOptions) || Object.values(raw.defaultOptions).some(v => !Array.isArray(v) || v.some(x => typeof x !== 'string'))) errors.push('defaultOptions: must map an arg to a list of strings')
    else defaultOptions = raw.defaultOptions as Record<string, string[]>
  }
  if (errors.length > 0 || !source) return { card: null, fork: null, errors, warnings }
  return {
    card: null,
    fork: {
      cardVersion: raw.cardVersion as number,
      id: raw.id as string,
      label: (raw.label as string).trim(),
      description: typeof raw.description === 'string' ? raw.description : undefined,
      extends: 'llama.cpp',
      source,
      params,
      defaultOptions
    },
    errors,
    warnings
  }
}

export interface ValidateOptions {
  // A card shipped with the app for one of its own engines (llama.cpp, Strata).
  // Such an engine is installed, updated and started by the app's own code, so
  // the card only has to describe it: its parameter list is read from the card,
  // `launch` is optional and `native` says what the app does itself.
  native?: boolean
}


function plainRelPath(p: string): boolean {
  return p.length > 0 && !/^([a-zA-Z]:|[\\/])/.test(p) && !p.split(/[\\/]/).some(seg => seg === '..' || seg === '')
}

function checkFileList(raw: unknown, where: string, errors: string[], allowWildcard: boolean): CardFile[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) { errors.push(`${where}: must be a list of files, or of lists of files of which any one will do`); return undefined }
  const out: CardFile[] = []
  for (const entry of raw) {
    const names = typeof entry === 'string' ? [entry] : Array.isArray(entry) && entry.length > 0 && entry.every(isStr) ? entry as string[] : null
    if (!names) { errors.push(`${where}: each entry must be a file path, or a non-empty list of paths`); return undefined }
    for (const n of names) {
      if (!plainRelPath(n)) { errors.push(`${where}: "${n}" must be a path inside the folder, written with / (no .. and no leading /)`); return undefined }
      if (!allowWildcard && n.includes('*')) { errors.push(`${where}: "${n}" has a *; a repository's files are looked up by their exact path`); return undefined }
    }
    out.push(entry as CardFile)
  }
  return out
}

function checkDetect(raw: unknown, errors: string[], warnings: string[]): CardDetect | undefined {
  if (!isObj(raw)) { errors.push('engine.detect: must be an object with "files"'); return undefined }
  unknownKeys(raw, ['files', 'repo', 'roots'], 'engine.detect', warnings)
  const before = errors.length
  const files = checkFileList(raw.files, 'engine.detect.files', errors, true)
  const repo = raw.repo !== undefined ? checkFileList(raw.repo, 'engine.detect.repo', errors, false) : undefined
  let roots: string[] | undefined
  if (raw.roots !== undefined) {
    if (!Array.isArray(raw.roots) || !raw.roots.every(r => isStr(r) && plainRelPath(r))) errors.push('engine.detect.roots: must be a list of folders inside the repository')
    else roots = raw.roots as string[]
  }
  if (errors.length > before || !files) return undefined
  return { files, ...(repo ? { repo } : {}), ...(roots ? { roots } : {}) }
}

// The files that identify a card's engine in a folder.
export function cardDetectFiles(card: Pick<EngineCard, 'engine'>): CardFile[] {
  return card.engine.detect.files
}

// The files that identify the engine's repository, and the folders besides its root they may sit in.
export function cardRepoDetect(card: Pick<EngineCard, 'engine'>): { files: CardFile[]; roots: string[] } {
  const d = card.engine.detect
  return { files: d.repo ?? d.files, roots: ['', ...(d.roots ?? [])] }
}

// Whether `exists` finds every entry of a detection list (a list entry needs any one of its files).
export function detectionMet(files: CardFile[], exists: (path: string) => boolean | Promise<boolean>): Promise<boolean> {
  return Promise.all(files.map(async entry => {
    for (const n of typeof entry === 'string' ? [entry] : entry) if (await exists(n)) return true
    return false
  })).then(all => all.length > 0 && all.every(Boolean))
}

export function validateEngineCard(raw: unknown, opts: ValidateOptions = {}): CardValidation {
  const errors: string[] = []
  const warnings: string[] = []
  if (!isObj(raw)) return { card: null, errors: ['The file must hold one JSON object.'], warnings }
  if (raw.extends !== undefined) return validateForkCard(raw)
  unknownKeys(raw, ['cardVersion', 'id', 'label', 'description', 'priority', 'chatPath', 'engine', 'source', 'install', 'release', 'launch', 'params', 'overrides', 'checkpoints', 'memory', ...(opts.native ? ['native'] : [])], 'card', warnings)

  checkIdentity(raw, errors, !!opts.native)
  if (opts.native) {
    if (!isStr(raw.native)) errors.push('native: required in a card shipped for a built-in engine, saying what the app does itself')
    if (isStr(raw.id) && !isBuiltinEngine(raw.id)) errors.push(`native: \"${raw.id}\" is not a built-in engine`)
  }

  let folder = ''
  if (!isObj(raw.engine) || !isStr(raw.engine.folder)) errors.push('engine.folder: required, the engine\'s folder name inside the engines folder')
  else {
    folder = raw.engine.folder.trim()
    unknownKeys(raw.engine, ['folder', 'platforms', 'detect', 'modelExtensions', 'architectures', 'sdk', 'sdkMin'], 'engine', warnings)
    if (/[\\/:*?"<>|]/.test(folder) || folder.startsWith('.')) errors.push('engine.folder: must be a plain folder name')
    else if (RESERVED_FOLDERS.has(folder.toLowerCase())) errors.push(`engine.folder: "${folder}" is reserved`)
  }

  let platforms: CardOs[] | undefined
  if (isObj(raw.engine) && raw.engine.platforms !== undefined) {
    const p = raw.engine.platforms
    if (!Array.isArray(p) || p.length === 0 || p.some(x => !CARD_OSES.includes(x as CardOs))) {
      errors.push(`engine.platforms: must be a list of the systems the engine runs on (${CARD_OSES.join(', ')})`)
    } else {
      platforms = CARD_OSES.filter(os => p.includes(os))
      if (platforms.length !== p.length) warnings.push('engine.platforms: a system is listed twice')
    }
  }

  if (raw.priority !== undefined && !(typeof raw.priority === 'number' && Number.isFinite(raw.priority))) errors.push('priority: must be a number')

  if (raw.chatPath !== undefined && !(isStr(raw.chatPath) && /^\/(?!\/)[^\s?#\\]*$/.test(raw.chatPath))) errors.push('chatPath: must be a path on the engine\'s server, such as "/"')

  let architectures: string[] | undefined
  if (isObj(raw.engine) && raw.engine.architectures !== undefined) {
    const a = raw.engine.architectures
    if (!Array.isArray(a) || a.length === 0 || a.some(x => !isStr(x))) errors.push('engine.architectures: must be a list of GGUF architecture names ("qwen35")')
    else architectures = a as string[]
  }

  let modelExtensions: string[] | undefined
  if (isObj(raw.engine) && raw.engine.modelExtensions !== undefined) {
    const x = raw.engine.modelExtensions
    if (!Array.isArray(x) || x.length === 0 || x.some(e => !isStr(e) || !/^\.[a-z0-9]{1,12}$/i.test(e))) {
      errors.push('engine.modelExtensions: must be a list of file extensions, each with its dot (".basalt")')
    } else {
      modelExtensions = [...new Set(x.map(e => (e as string).toLowerCase()))]
    }
  }

  let sdk: CardSdkKind | CardSdkKind[] | undefined
  if (isObj(raw.engine) && raw.engine.sdk !== undefined) {
    const value = raw.engine.sdk
    const list = Array.isArray(value) ? value : [value]
    if (list.length === 0 || list.some(x => x !== 'rocm' && x !== 'cuda') || new Set(list).size !== list.length) errors.push('engine.sdk: must be "rocm", "cuda", or a non-empty list of them')
    else sdk = Array.isArray(value) ? list as CardSdkKind[] : list[0] as CardSdkKind
  }

  let sdkMin: CardSdkMin | undefined
  if (isObj(raw.engine) && raw.engine.sdkMin !== undefined) {
    const value = raw.engine.sdkMin
    const validVersion = (v: unknown): v is string => isStr(v) && /^\d+(\.\d+){0,2}$/.test(v)
    if (validVersion(value)) {
      if (!sdk) errors.push('engine.sdkMin: needs engine.sdk, which names the SDK it is the oldest release of')
      else if (Array.isArray(sdk) && sdk.length > 1) errors.push('engine.sdkMin: use a map when engine.sdk lists several SDKs')
      else sdkMin = value
    } else if (isObj(value)) {
      const entries = Object.entries(value)
      const kinds = sdk ? (Array.isArray(sdk) ? sdk : [sdk]) : []
      if (entries.length === 0 || entries.some(([k, v]) => (k !== 'rocm' && k !== 'cuda') || !validVersion(v))) errors.push('engine.sdkMin: must be a version such as "13.0", or a map of SDK names to versions')
      else if (!sdk) errors.push('engine.sdkMin: needs engine.sdk, which names the SDK it is the oldest release of')
      else if (entries.some(([k]) => !kinds.includes(k as CardSdkKind))) errors.push('engine.sdkMin: names an SDK that engine.sdk does not list')
      else sdkMin = Object.fromEntries(entries) as CardSdkMin
    } else errors.push('engine.sdkMin: must be a version such as "13.0", or a map of SDK names to versions')
  }

  const detect = isObj(raw.engine) ? (raw.engine.detect === undefined
    ? (errors.push('engine.detect: required, the files that identify the engine: { "files": [["bin/server", "bin/server.exe"]], "repo": ["setup.py"] }'), undefined)
    : checkDetect(raw.engine.detect, errors, warnings)) : undefined

  let launch: CardLaunch | null = null
  if (!isObj(raw.launch)) {
    if (opts.native) launch = { file: [], argv: [] }
    else errors.push('launch: required')
  } else {
    const l = raw.launch
    unknownKeys(l, ['file', 'argv', 'env', 'ready', 'stop', 'metrics', 'probe', 'configFile'], 'launch', warnings)
    if (l.configFile !== undefined) {
      const c = l.configFile
      const ok = isObj(c) && c.format === 'yaml' && isStr(c.flag) && c.flag.startsWith('-') &&
        (c.serverKeys === undefined || (Array.isArray(c.serverKeys) && c.serverKeys.every(isStr))) &&
        (c.defaults === undefined || (isObj(c.defaults) && Object.values(c.defaults).every(v => typeof v === 'string')))
      if (!ok) errors.push('launch.configFile: needs "format": "yaml" and "flag"; "serverKeys" is a list of names and "defaults" maps names to strings')
      else unknownKeys(c as Record<string, unknown>, ['format', 'flag', 'serverKeys', 'defaults'], 'launch.configFile', warnings)
    }
    const files: string[] = []
    const addFile = (v: unknown, where: string): void => {
      const list = Array.isArray(v) ? v : [v]
      if (list.length === 0 || list.some(x => !isStr(x))) errors.push(`${where}: must be a file name, or a list of file names`)
      else files.push(...(list as string[]))
    }
    if (isStr(l.file) || Array.isArray(l.file)) addFile(l.file, 'launch.file')
    else if (isObj(l.file) && Object.keys(l.file).length > 0) {
      for (const [k, v] of Object.entries(l.file)) {
        if (!PLATFORMS.includes(k)) errors.push(`launch.file: unknown platform "${k}" (use ${PLATFORMS.join(', ')})`)
        else addFile(v, `launch.file.${k}`)
      }
    } else errors.push('launch.file: required, the launcher relative to the engine folder (or one per platform)')
    for (const f of files) { const bad = relativeFileProblem(f); if (bad) errors.push(`launch.file "${f}": ${bad}`) }

    if (!Array.isArray(l.argv)) errors.push('launch.argv: required, a list of arguments')
    else l.argv.forEach((t, i) => {
      const where = `launch.argv[${i}]`
      if (typeof t === 'string') checkArgvToken(t, where, errors, true)
      else if (Array.isArray(t) && t.length > 0 && t.every(x => typeof x === 'string')) (t as string[]).forEach(x => checkArgvToken(x, where, errors, false))
      else errors.push(`${where}: must be a string or a list of strings`)
    })

    if (l.env !== undefined) {
      if (!isObj(l.env) || Object.values(l.env).some(v => typeof v !== 'string')) errors.push('launch.env: must map names to strings')
      else for (const [k, v] of Object.entries(l.env)) checkArgvToken(v as string, `launch.env.${k}`, errors, false)
    }
    if (l.ready !== undefined) {
      if (!isObj(l.ready) || (l.ready.log === undefined && l.ready.http === undefined)) errors.push('launch.ready: needs "log" (a regular expression) and/or "http" (a path)')
      else {
        unknownKeys(l.ready, ['log', 'http'], 'launch.ready', warnings)
        if (l.ready.log !== undefined) {
          try { new RegExp(String(l.ready.log)) } catch { errors.push('launch.ready.log: not a valid regular expression') }
        }
        if (l.ready.http !== undefined && !(isStr(l.ready.http) && l.ready.http.startsWith('/'))) errors.push('launch.ready.http: must be a path starting with "/"')
      }
    }
    if (l.stop !== undefined) {
      if (!isObj(l.stop) || (l.stop.graceMs !== undefined && !(typeof l.stop.graceMs === 'number' && l.stop.graceMs >= 0 && l.stop.graceMs <= 120000))) errors.push('launch.stop.graceMs: must be a number from 0 to 120000')
    }
    if (l.metrics !== undefined) {
      if (!isObj(l.metrics) || typeof l.metrics.format !== 'string' || !METRIC_FORMATS.includes(l.metrics.format)) errors.push(`launch.metrics.format: must be one of ${METRIC_FORMATS.join(', ')}`)
      else if (l.metrics.path !== undefined && !(isStr(l.metrics.path) && l.metrics.path.startsWith('/'))) errors.push('launch.metrics.path: must be a path starting with "/"')
    }
    if (l.probe !== undefined) {
      if (!isObj(l.probe) || !Array.isArray(l.probe.argv) || l.probe.argv.length === 0 || l.probe.argv.some(a => !isStr(a) || /[{}]/.test(a))) {
        errors.push('launch.probe.argv: must be a list of arguments without placeholders, such as ["--help-json"]')
      } else {
        unknownKeys(l.probe, ['argv', 'architectures'], 'launch.probe', warnings)
        if (l.probe.architectures !== undefined && !(isStr(l.probe.architectures) && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(l.probe.architectures))) errors.push('launch.probe.architectures: must be a key of the JSON, or keys joined by dots ("architectures")')
        else if (l.probe.architectures === undefined) warnings.push('launch.probe: names nothing to read (set "architectures")')
      }
    }
    launch = l as unknown as CardLaunch
  }

  const checked = raw.params === undefined ? undefined : checkParams(raw.params, errors, warnings, true)
  const declared = checked?.declared ?? new Map<string, CommandParam>()
  if (checked) checkParamRefs(declared, checked.pending, errors)
  const categoryNames = checked?.params.categories.map(c => c.name) ?? []
  const logic = checkCardLogic({ raw, params: declared, categories: categoryNames, errors, warnings })
  const source = checkSource(raw.source, 'source', errors, warnings, true)
  const install = checkInstall(raw.install, errors, warnings)
  const release = checkRelease(raw.release, !!source, errors, warnings)
  if (release && source && repoHost(source.repo) !== 'github.com') errors.push('release: releases are read from GitHub only; leave it out for a repository elsewhere')
  if (platforms && launch) {
    const probe = { launch } as EngineCard
    for (const os of platforms) {
      if (cardLauncherCandidates(probe, OS_NODE[os]).length === 0) errors.push(`launch.file: no launcher for ${os}, which engine.platforms lists (name one, or a default)`)
    }
    if (isObj(launch.file) && !Array.isArray(launch.file)) {
      for (const k of Object.keys(launch.file)) if (CARD_OSES.includes(k as CardOs) && !platforms.includes(k as CardOs)) warnings.push(`launch.file.${k} is never used: the engine does not run on ${k}`)
    }
  }
  if (platforms && release) {
    for (const os of platforms) {
      if (cardReleasePatterns({ release } as EngineCard, OS_NODE[os]).length === 0) warnings.push(`release.assets: nothing to download for ${os}, so it can only be built there (add a pattern or a default)`)
    }
    for (const k of Object.keys(release.assets)) if (CARD_OSES.includes(k as CardOs) && !platforms.includes(k as CardOs)) warnings.push(`release.assets.${k} is never used: the engine does not run on ${k}`)
  }
  if (logic.rules || logic.blocks || logic.presets || logic.chrome || logic.sections || logic.hidden) {
    if (!checked) errors.push('params.rules, blocks, presets and chrome need params.categories')
  }
  if (errors.length > 0 || !launch) return { card: null, errors, warnings }
  const params = checked ? { ...checked.params, ...(logic.rules ? { rules: logic.rules } : {}), ...(logic.blocks ? { blocks: logic.blocks } : {}), ...(logic.presets ? { presets: logic.presets } : {}), ...(logic.chrome ? { chrome: logic.chrome } : {}), ...(logic.sections ? { sections: logic.sections } : {}), ...(logic.hidden ? { hidden: logic.hidden } : {}) } : undefined
  return {
    card: {
      cardVersion: raw.cardVersion as number,
      id: raw.id as string,
      label: (raw.label as string).trim(),
      description: typeof raw.description === 'string' ? raw.description : undefined,
      ...(typeof raw.priority === 'number' ? { priority: raw.priority } : {}),
      ...(isStr(raw.chatPath) ? { chatPath: raw.chatPath } : {}),
      engine: { folder, ...(platforms ? { platforms } : {}), ...(modelExtensions ? { modelExtensions } : {}), ...(architectures ? { architectures } : {}), ...(sdk ? { sdk } : {}), ...(sdkMin ? { sdkMin } : {}), detect: detect! },
      ...(opts.native && isStr(raw.native) ? { native: raw.native } : {}),
      ...(source ? { source } : {}),
      ...(install ? { install } : {}),
      ...(release ? { release } : {}),
      launch,
      params,
      ...(logic.overrides ? { overrides: logic.overrides } : {}),
      ...(logic.checkpoints ? { checkpoints: logic.checkpoints } : {}),
      ...(logic.memory ? { memory: logic.memory } : {})
    },
    errors,
    warnings
  }
}

// The parameters a card marks as common, which make up its Common view.
export function commonArgsOf(card: Pick<EngineCard, 'params'>): Set<string> {
  const out = new Set<string>()
  for (const c of card.params?.categories ?? []) for (const p of c.commands) if (p.common && !p.internal) out.add(p.arg)
  return out
}

// A card has a Common view when it marks at least one parameter common; otherwise there is only the full list.
export function cardHasCommon(card: Pick<EngineCard, 'params'>): boolean {
  return commonArgsOf(card).size > 0
}

export function cardToEngineDef(card: EngineCard): EngineDef {
  const formatSpecific = !!card.engine.modelExtensions && !card.engine.modelExtensions.includes('.gguf')
  const architectureSpecific = !!card.launch.probe || !!card.engine.architectures
  return {
    id: card.id,
    label: card.label,
    // Format-only and architecture-probing engines are model-specific.
    kind: formatSpecific || architectureSpecific ? 'model-specific' : 'generic',
    ...(card.engine.modelExtensions ? { modelExtensions: card.engine.modelExtensions } : {}),
    install: card.source ? 'git' : 'local',
    ...(card.priority !== undefined ? { priority: card.priority } : {}),
    ...(card.engine.architectures ? { architectures: card.engine.architectures } : {}),
    caps: {
      gpuLayers: false, backendSelection: 'flag', paramViewModes: cardHasCommon(card), slotCheckpoints: !!card.checkpoints,
      autoFit: false, samplingFlags: false, vramEstimator: card.memory?.estimator === 'llama' ? 'llama' : 'none'
    },
    buildLabel: 'Engine version',
    followLabel: 'Follow global repo',
    card
  }
}

const PLATFORM_KEY: Record<string, CardPlatform> = { win32: 'windows', darwin: 'macos', linux: 'linux' }

const OS_NODE: Record<CardOs, string> = { windows: 'win32', macos: 'darwin', linux: 'linux' }
const OS_NAME: Record<CardOs, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }

// The systems a card's engine runs on (all of them when the card does not say).
export function cardPlatforms(card: EngineCard): CardOs[] {
  return card.engine.platforms ?? CARD_OSES
}

// Whether the engine runs on a system, given as Node names it (win32, darwin, linux).
export function cardSupportsPlatform(card: EngineCard, platform: string): boolean {
  const os = PLATFORM_KEY[platform]
  return !!os && os !== 'default' && cardPlatforms(card).includes(os)
}

// "Linux only", "Windows and macOS"; null for an engine that runs everywhere.
export function cardPlatformsLabel(card: EngineCard): string | null {
  const list = cardPlatforms(card)
  if (list.length === CARD_OSES.length) return null
  const names = list.map(os => OS_NAME[os])
  return names.length === 1 ? `${names[0]} only` : names.join(' and ')
}

// What to tell someone on a system the engine does not run on.
export function cardUnsupportedMessage(card: EngineCard): string {
  return `${card.label} runs on ${cardPlatformsLabel(card)?.replace(/ only$/, '') ?? 'other systems'} only, so it cannot be installed or run on this system.`
}

// A system to show command lines for: the host's when the engine runs there, else its first.
export function cardSamplePlatform(card: EngineCard, host: string): string {
  return cardSupportsPlatform(card, host) ? host : OS_NODE[cardPlatforms(card)[0]]
}

// Launcher candidates for a platform, in the order they are tried.
export function cardLauncherCandidates(card: EngineCard, platform: string): string[] {
  const f = card.launch.file
  const list = (v: CardFile | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v])
  if (typeof f === 'string' || Array.isArray(f)) return list(f)
  const own = f[PLATFORM_KEY[platform] ?? 'default']
  return own !== undefined ? list(own) : list(f.default)
}

// The type folder a card engine's downloaded releases go in: <folder>/release/<tag>/.
export const CARD_RELEASE_TYPE = 'release'

// How a card engine's tracker entry is installed: downloaded when the card offers
// releases (and the entry is not a branch added by hand, which has no releases of
// its own), unless Build from Source was chosen. A card without releases only builds.
export function cardInstallMode(
  card: EngineCard | null | undefined,
  entry: { branch?: string; fromCard?: string },
  chosen?: 'source' | 'binary'
): 'source' | 'binary' {
  if (!card?.release) return 'source'
  if (entry.branch && !entry.fromCard) return 'source'
  return chosen === 'source' ? 'source' : 'binary'
}

// The patterns that pick this platform's prebuilt download, in the order they are tried.
export function cardReleasePatterns(card: EngineCard, platform: string): string[] {
  const a = card.release?.assets
  if (!a) return []
  return a[PLATFORM_KEY[platform] ?? 'default'] ?? a.default ?? []
}

// The first asset (by pattern order, then listing order) that matches this platform's patterns.
export function pickCardAsset<T extends { name: string }>(card: EngineCard, platform: string, assets: T[]): T | null {
  for (const pattern of cardReleasePatterns(card, platform)) {
    const re = new RegExp(pattern, 'i')
    const hit = assets.find(a => re.test(a.name))
    if (hit) return hit
  }
  return null
}

// The first launcher candidate, for showing in the interface.
export function cardLauncherFile(card: EngineCard, platform: string): string | null {
  return cardLauncherCandidates(card, platform)[0] ?? null
}

export interface LauncherFs {
  exists: (path: string) => boolean
  // Names inside a folder; empty when it cannot be read.
  list: (path: string) => string[]
}

function segmentPattern(seg: string): RegExp {
  return new RegExp('^' + seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$', 'i')
}

// The first launcher candidate that exists under `dir`, as a path relative to it.
// "*" matches within one name, so "venv/*/python.exe" finds whichever folder is there.
export function findLauncher(dir: string, candidates: string[], fs: LauncherFs): string | null {
  for (const cand of candidates) {
    const segs = cand.split('/').filter(Boolean)
    let found: string[] = ['']
    for (const seg of segs) {
      const next: string[] = []
      for (const base of found) {
        const abs = base ? `${dir}/${base}` : dir
        if (!seg.includes('*')) {
          const rel = base ? `${base}/${seg}` : seg
          if (fs.exists(`${dir}/${rel}`)) next.push(rel)
          continue
        }
        const re = segmentPattern(seg)
        for (const name of fs.list(abs).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
          if (re.test(name)) next.push(base ? `${base}/${name}` : name)
        }
      }
      found = next
      if (found.length === 0) break
    }
    if (found.length > 0 && segs.length > 0) return found[0]
  }
  return null
}

export interface CardLaunchInput {
  modelPath: string
  port: number
  host?: string
  apiKey?: string
  engineDir: string
  args: Record<string, unknown>
  // What expressions can see besides the arguments; empty values when left out.
  context?: Partial<CardContext>
  // Parameters forced by the engine's override fields, by arg.
  overrideArgs?: Record<string, unknown>
  // Values the app supplies for parameters the Template leaves unset.
  autoArgs?: Record<string, unknown>
}

function dirOf(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i > 0 ? p.slice(0, i) : p
}

export function cardPlaceholderValues(input: CardLaunchInput): Record<string, string> {
  const hostArg = input.host ?? input.args['--host']
  const keyArg = input.apiKey ?? input.args['--api-key']
  return {
    model: input.modelPath,
    modelDir: input.modelPath ? dirOf(input.modelPath) : '',
    port: input.port > 0 ? String(input.port) : '',
    host: hostArg ? String(hostArg) : '',
    apiKey: keyArg ? String(keyArg) : '',
    engineDir: input.engineDir,
    name: input.context?.template?.name ?? ''
  }
}

function fill(text: string, values: Record<string, string>): { text: string; empty: boolean } {
  let empty = false
  const out = text.replace(PLACEHOLDER_RE, (_m, name: string) => {
    const v = values[name] ?? ''
    if (v === '') empty = true
    return v
  })
  return { text: out, empty }
}

export function cardContextOf(input: CardLaunchInput): CardContext {
  const base = emptyCardContext()
  return { ...base, ...input.context, args: input.args }
}

// Whether a launch word takes a value from the Template ({model}, {port}, {host}, {apiKey}, {name}, ...).
const fromTemplate = (word: string) => /\{(?!params\})[A-Za-z]+\}/.test(word)

// The flags the launch gives a value from the Template: the model, port, host, API key, name. The app sets them,
// so the Custom Arguments leave them out. They are read from the launch's own argument list, so each card names
// its own (`--port` or `-p`); a fork card has no launch of its own and keeps llama.cpp's.
export function cardReservedFlags(card: Pick<EngineCard, 'launch'>): Set<string> {
  const words = card.launch.argv.flatMap(t => Array.isArray(t) ? t : [t])
  const out = new Set<string>()
  words.forEach((word, i) => {
    if (!word.startsWith('-')) return
    const eq = word.indexOf('=')
    if (eq > 0) { if (fromTemplate(word.slice(eq + 1))) out.add(word.slice(0, eq)); return }
    const next = words[i + 1]
    if (next !== undefined && !next.startsWith('-') && fromTemplate(next)) out.add(word)
  })
  return out
}

// The launcher's arguments, or what is missing for them. `resolved` is the
// state the arguments were built from, for previews that show what was applied.
export function buildCardArgv(card: EngineCard, input: CardLaunchInput): { argv: string[]; resolved: ResolvedCard } | { error: string } {
  const ctx = cardContextOf(input)
  const resolved = resolveCard(card, { ...input.args, ...input.autoArgs }, ctx, input.overrideArgs)
  if (resolved.missing.length > 0) return { error: resolved.missing.map(m => m.message).join(' ') }
  const values = cardPlaceholderValues({ ...input, args: resolved.args })
  const usesModel = JSON.stringify(card.launch.argv).includes('{model')
  if (usesModel && !values.model) return { error: `${card.label} needs a model file. Pick one in the Template.` }
  const argv: string[] = []
  for (const token of card.launch.argv) {
    // Free-text flags the card does not list follow the listed parameters.
    if (token === '{params}') { argv.push(...cardParamTokens(card, resolved, ctx), ...customArgsLaunchTokens(resolved.args[CUSTOM_ARGS_KEY], cardReservedFlags(card))); continue }
    if (Array.isArray(token)) {
      const filled = token.map(t => fill(t, values))
      if (!filled.some(f => f.empty)) argv.push(...filled.map(f => f.text))
      continue
    }
    const f = fill(token, values)
    if (!f.empty) argv.push(f.text)
  }
  return { argv, resolved }
}

export function cardEnv(card: EngineCard, input: CardLaunchInput): Record<string, string> {
  const values = cardPlaceholderValues(input)
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(card.launch.env ?? {})) out[k] = fill(v, values).text
  return out
}

// One card file as the Settings list and the renderer's engine registry see it.
export interface EngineCardInfo {
  id: string
  label: string
  // An engine card starts a program; a fork card adds a llama.cpp fork to the tracker.
  kind: 'engine' | 'fork'
  repo?: string
  branch?: string
  paramCount: number
  description?: string
  folder?: string
  file: string
  source: 'built-in' | 'custom'
  // Set for the card of an engine the app itself runs (llama.cpp, Strata).
  native?: string
  valid: boolean
  replaces: boolean
  errors: string[]
  warnings: string[]
  launcher: string | null
  card: EngineCard | null
}

// What a probe's output says: the architectures, when the JSON has the list where the card says. Anything else
// (not JSON, no such key, not a list of short names) is "not known", never an error: an older build of the engine
// does not answer, and the card then shows no warning rather than a wrong one.
export function parseProbeOutput(stdout: string, probe: CardProbe): { architectures: string[] | null } {
  const none = { architectures: null }
  if (!probe.architectures) return none
  let value: unknown
  try { value = JSON.parse(stdout) } catch { return none }
  for (const key of probe.architectures.split('.')) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.prototype.hasOwnProperty.call(value, key)) return none
    value = (value as Record<string, unknown>)[key]
  }
  if (!Array.isArray(value) || value.length > 500 || value.some(x => typeof x !== 'string' || x.length === 0 || x.length > 100)) return none
  return { architectures: [...new Set(value as string[])] }
}
