import type { RunOn } from './runOn'
import type { CardBlock, CardPreset } from './cardLogic'
// ============================================================================
// Shared types used by main process, preload and renderer.
// ============================================================================

import type { EngineId, InstallKind } from './engines'
import type { StrataVerdictKind, StrataWeights } from './strata'
import type { BuildPlatform } from './assetPlatform'

// A single .gguf model file that lives inside a model group (folder).
export interface ModelEntry {
  name: string
  path: string
  size: number
  // Set when this entry stands for a model split into shards: `path` is its
  // first shard present, `size` covers the shards present.
  shards?: ModelShards
}

export interface ModelShards {
  present: number      // how many of the promised shards exist on disk
  total: number        // how many the file names promise
  files: ModelEntry[]  // the shards present, in order
}

// Multimodal projector file detected alongside models in the same folder.
export interface MmprojFile {
  name: string
  path: string
  size: number
  // The precision read from the file name ("BF16", "F16", "Q8_0"), when it has one.
  quant?: string
}

// A sidecar draft/speculative-head file detected alongside models in the
// same folder — same treatment as MmprojFile (shown non-interactively in the
// Models tab, excluded from the Template Model File dropdown), but tagged
// with its detected tier.
export interface SpecDecodeSidecarFile {
  name: string
  path: string
  size: number
  tier: number
  method: string
  label: string
}

// LM-Studio style grouping: one folder may hold several .gguf model files plus
// (optionally) a single shared mmproj file. All models in the folder share it.
export interface ModelGroup {
  folder: string        // display name (folder basename)
  folderPath: string    // absolute path to the folder
  external: boolean     // true when the folder is under an external model folder
  rootPath?: string     // the models folder the group was detected in (set by the model listing)
  models: ModelEntry[]  // .gguf/.bin/.ggml/.strata files excluding mmproj, Strata companions and spec-decode sidecars
  // The projector used by default: the most precise one found (see mmprojRank).
  mmproj: MmprojFile | null
  // Every projector found in the folder, best first; mmproj is the first of them.
  mmprojs: MmprojFile[]
  specDecodeSidecars: SpecDecodeSidecarFile[]
  strataCompanions?: StrataCompanionFile[]
  totalSize: number     // sum of models + mmproj + Strata companions
  modelSize: number     // sum of models only
}

// A file that belongs to a Strata pack model and is not a model itself: the
// picture reader (Vision) or Hy4-Flash's Engram shard.
export interface StrataCompanionFile {
  name: string
  path: string
  size: number
  role: 'vision' | 'engram'
}

// XLM Studio's own update (main/appUpdate.ts): the commit this app was built from against the newest one.
export interface AppUpdateView {
  version: string
  repo: string
  branch: string
  current: string | null
  latest: string | null
  behind: boolean
  phase: 'idle' | 'checking' | 'building' | 'ready' | 'error'
  error: string | null
  checkedAt: number | null
  ready: { commit: string } | null
  auto: boolean
  canInstall: boolean
}

// What the last look for engines put into the engines folder by hand did (see main/engineAdopt.ts).
export interface EngineAdoption {
  adopted: Array<{ from: string; to: string; label: string }>
  // The same engine, type and version is already installed by the app.
  conflicts: Array<{ from: string; existing: string; label: string }>
  // Looks like an engine but could not be checked or classified.
  unchecked: Array<{ from: string; reason: string }>
  // Copies of one install that match exactly; only one of them is listed.
  identical?: Array<{ label: string; kept: string; hidden: string[] }>
}

export interface BackendVersion {
  id: string              // unique key: `${rootIndex}::${backendKey}::${version}`
  name: string            // stable version identifier (version subfolder name) — used for template matching
  displayName: string     // human readable, e.g. "llama.cpp: (b10448-...)"
  backendKey: string      // fork folder name, e.g. "llama.cpp" — used for commands lookup
  // Backend variant folder name (e.g. "vulkan", "cuda-12.4", "rocm") for
  // installs made under the multi-type layout <backendKey>/<type>/<version>/.
  // Undefined/null for legacy installs made before multi-type support
  // existed (<backendKey>/<version>/ directly) -- those still work exactly
  // as before, just without a known type for VRAM-overhead detection.
  backendType?: string | null
  version: string         // version subfolder name (alias of `name`)
  path: string            // absolute path to the directory containing the exe (cwd)
  exe: string             // exe filename, relative to `path`
  // GPU runtime libraries (ggml-cuda.dll, ggml-vulkan.dll, ggml-hip.dll, or
  // their lib*.so equivalents) found alongside the exe — see backendOverhead.ts,
  // where this is the authoritative signal for detectBackendRuntimeType.
  runtimeLibs?: string[]
  hasCommands: boolean    // whether a commands.json exists for backendKey
  // Which engine this install belongs to. Absent on llama.cpp installs. For a
  // git-installed engine (Strata) `path` is the clone, `exe` the launcher
  // script and `version` the `git describe` label.
  engine?: EngineId
  rootDir: string         // backend root folder (default BACKEND_DIR or external)
  external: boolean       // true when discovered inside an external backend folder
  // Installed by the app (it left an install marker), as opposed to a folder
  // put into the engines folder by hand. Only these are ever deleted automatically.
  tracked?: boolean
  // The folder that carries the install marker (the version folder, or the clone).
  installDir?: string
  // The commit a git-based install is on, or the one a build was made from.
  commit?: string | null
  // The version as shown (see shared/engineVariants.ts): `old-` when the
  // Engine Tracker knows a newer one, `-custom[-N]` for modified or differing
  // copies of the same version. `name` stays the folder name, except for those copies.
  versionLabel?: string
  // True for an install older than the Engine Tracker's latest.
  old?: boolean
}

export interface CommandParam {
  arg: string
  short?: string
  // Further spellings llama-server accepts for the same flag (e.g.
  // --cache-type-k-draft for --spec-draft-type-k). Used when importing a
  // command and when MCP callers name a parameter; the stored key is always
  // `arg`.
  aliases?: string[]
  label: string
  description: string
  type: 'boolean' | 'number' | 'string' | 'select' | 'text'
  default?: string | number | boolean | null
  options?: string[]
  min?: number
  max?: number
  placeholder?: string
  env?: string
  deprecated?: boolean
  // When true, the select widget for this param omits the synthetic empty
  // "Default" choice — used for params (like --load-mode) whose own option
  // list already includes an explicit value equivalent to "don't override
  // this" (e.g. 'auto'), so a separate blank placeholder would just be a
  // confusing duplicate of one of the real choices.
  requireValue?: boolean
  // Custom label for the synthetic empty "Default" choice (ignored when
  // requireValue is set, since that choice doesn't exist then). Use when
  // "Default" would be misleading -- e.g. --lazy-mode's blank choice isn't
  // a value preference, it's "never pass this flag", because older backend
  // builds don't recognize it and reject the argument outright.
  emptyLabel?: string
  // Display text for select options whose stored value is cryptic.
  optionLabels?: Record<string, string>
  // Engine cards only: the flag sent when a boolean is switched off on
  // purpose, and how a value joins its flag ("--flag value" or "--flag=value").
  offArg?: string
  format?: 'space' | 'equals'
  // Engine cards only. `widget` picks how the value is edited, the rest shapes
  // what is sent and lets values depend on the model, the hardware or other
  // parameters.
  widget?: 'slider' | 'segmented' | 'tristate' | 'password' | 'textarea' | 'file' | 'folder' | 'list' | 'keyvalue'
  slider?: { step?: number; scale?: 'linear' | 'ladder'; allowAuto?: boolean; recommended?: number; recommendedLabel?: string }
  // Stored and shown, never sent: a switch that rules and groups react to.
  internal?: boolean
  // Part of the Common view: the parameters most Templates touch. With none marked, an engine has no Common view.
  common?: boolean
  // List widgets: one flag per item, or one flag with the items joined.
  repeat?: boolean
  join?: string
  // Maps what the editor stores to what is sent.
  valueMap?: Record<string, string>
  // Expressions, by the field they compute (min, max, default, label,
  // description, options) or, for `emit`, the value that is sent.
  exprs?: Partial<Record<'min' | 'max' | 'default' | 'label' | 'description' | 'options' | 'emit', string>>
  // Options that depend on another select's value.
  optionsBy?: { arg: string; map: Record<string, string[]> }
}
export interface CommandCategory {
  name: string
  icon: string
  commands: CommandParam[]
}
// How an app-drawn editor lays itself out, from the card of its engine (see cardLogic.nativeLayoutOf).
export interface NativeLayoutBlock {
  id: string
  block: CardBlock
  section: string
  title: string
  keywords: string
  // False leaves the block out of the Common view; left out, it is shown in both.
  common?: boolean
}
// A section of an app-drawn editor's parameter list: rows taken from categories (all of them, or `only`
// those, or all but `skip`), `lead` first in that order. The icon is the one of category `iconFrom`.
export interface NativeSectionDef {
  key: string
  iconFrom: string
  from: Array<{ category: string; only?: string[]; skip?: string[] }>
  lead?: string[]
}
export interface NativeLayout {
  // Left out, every category is a section.
  sections?: NativeSectionDef[]
  // Parameters the editor has no row for: another widget sets them, or the app does.
  hidden: string[]
  // The card's presets (see cardLogic.CardPreset), for the editor's FULL AUTO / Quick / Manual bar.
  presets?: CardPreset[]
  blocks: NativeLayoutBlock[]
  // Widgets above the sections: `header` goes to the Template card's header, `top` above the list.
  chrome: { header: string[]; top: string[] }
}
export interface CommandsSchema {
  version: string
  categories: CommandCategory[]
  // Only for an engine the app draws itself: its card's layout.
  layout?: NativeLayout
}
export interface EngineValues {
  args: Record<string, string | number | boolean | null>
  backendKey?: string
  backendVersion?: string
  backendType?: string | null
}
export interface Template {
  id: string
  name: string
  description?: string
  // backendVersion is the version subfolder name (BackendVersion.name), which
  // is only unique within a single fork. backendKey (BackendVersion.backendKey)
  // pins the fork itself, since forks tracking the same upstream can end up
  // with identical version tags (e.g. two forks both cutting a "b10448"
  // release). Templates saved before this field existed have no backendKey
  // and fall back to a name-only match at run time.
  backendVersion?: string
  backendKey?: string
  // Pins the specific GPU-runtime variant (vulkan, cuda-12.4, rocm, ...) —
  // see shared/backendType.ts. Needed because backendKey+backendVersion
  // alone stopped being unique once multi-backend-type support shipped: the
  // SAME fork+version can exist under several type folders at once (e.g. a
  // vulkan AND a rocm build of the same release tag), so without this a
  // template resolving "its" backend at run time could silently match
  // whichever variant happened to sort first and launch the wrong binary.
  // Undefined on templates saved before this field existed, or when the
  // matched backend has no explicit type (legacy single-type install) —
  // both fall back to a backendKey+version-only match.
  backendType?: string | null
  // The engine this template launches with. Absent means llama.cpp. The
  // fields above and `args` always hold the CURRENT engine's values; the
  // values of an engine the template switched away from are parked in
  // engineValues and restored when it is picked again.
  engine?: EngineId
  engineValues?: Partial<Record<EngineId, EngineValues>>
  modelPath?: string
  serverPort: number
  args: Record<string, string | number | boolean | null>
  tags?: string[]
  // The Templates-page folder this Template sits in; null or absent is the
  // top level. A folder id that no longer exists reads as the top level.
  folderId?: string | null
  // Deprecated: the per-Template Chat UI/API Only switch was removed (the
  // bundled webui is always available, "Open Chat" is always offered once
  // running — see settings.modelDefaults.autoOpenChatUI for the one
  // remaining auto-open control). Kept only so old Templates that still
  // have this field don't fail to parse; no longer read anywhere.
  launchMode?: 'chat' | 'api'
  createdAt: string
  updatedAt: string
  // First-poll and mean generation speed (tokens/sec) observed during the
  // most recently ENDED perf session for this template. Null until the
  // template has completed at least one tracked session; a template that
  // ran but never produced a generation data point (no completions sent)
  // keeps these null rather than 0, so callers can distinguish "no data
  // yet" from "measured zero".
  lastSessionFirstTps?: number | null
  lastSessionAvgTps?: number | null
  lastSessionAt?: number | null
  // Last N benchmark runs for this Template (N = settings.mcp.maxBenchmarkHistory),
  // newest first, trimmed on write. See mcpControl.ts's toolBenchmark/
  // toolDisplayBenchmark.
  benchmarkHistory?: BenchmarkRecord[]
  // At most one Template per (effective) port can be the "Main Template" for
  // that port -- see effectiveTemplatePort in ipc.ts, which is what "same
  // port" means here: it accounts for the global Base URL Override and this
  // Template's own __ignoreBaseUrlOverride flag, not just serverPort.
  // Enforced server-side in saveTemplateImpl, not just in the renderer.
  mainForPort?: boolean
  // Epoch ms when this Template was last marked mainForPort. Used purely to
  // order the star colors (earliest-starred port gets the first color) --
  // never touched when the Template is saved for any other reason.
  mainStarredAt?: number
  // Persisted card position in the Templates grid, assigned by drag-reorder.
  // Lower sorts first. Legacy templates without one are healed in on next
  // read (see listTemplatesImpl), so this is always present after that.
  order?: number
  _file?: string
}

// The non-secret routing state a chat window needs from its Template.
export interface ChatTemplateContext {
  id: string
  name: string
  engineChatUi?: boolean
  ignoreBaseUrlOverride?: boolean
}

export interface BenchmarkRecord {
  tag: string          // ISO date-time the benchmark ran, doubles as its identifier
  ranAt: number         // epoch ms, same instant as `tag`
  results: { prompt: string; kind: 'cold' | 'warm'; ttftMs: number; totalMs: number; tokensPredicted: number; genTps: number; promptTokens?: number; promptTps?: number }[]
  measurementConditions: string
  error: string | null
  // The Template's full args dict AT THE TIME this benchmark ran — what
  // display-benchmark's diff/full modes compare against the Template's
  // CURRENT args.
  paramsSnapshot: Record<string, any>
  runOn?: RunOn
}

export interface BenchmarkRunResult {
  success: boolean
  error?: string
  template?: string
  selfBenchmark?: boolean
  measurementConditions?: string
  callerRestartNote?: string
  results?: BenchmarkRecord['results']
  cancelled?: boolean
}

// MCP tool identifiers exposed by the control layer. Kept as a single list
// (rather than scattering string literals) so Settings, the control API and
// the skill generator all enumerate the exact same set.
export const MCP_TOOL_IDS = [
  'template-action',
  'wait',
  'sole-run',
  'ac-register',
  'ac-inbox',
  'ac-forget',
  'ac-send',
  'ac-roster',
  'ac-watch',
  'ac-route',
  'info-templates',
  'info-models',
  'info-engines',
  'info-tracked-backends',
  'list-engine-parameters',
  'engine-card-guide',
  'engine-card-check',
  'template-duplicate',
  'template-create',
  'template-edit',
  'total-ram',
  'free-ram',
  'apply-parameters-preset',
  'display-parameters-common',
  'display-parameters-full',
  'display-preview',
  'display-ts',
  'benchmark',
  'logs',
  'switch-template',
  'engine',
  'folder'
] as const
export type McpToolId = typeof MCP_TOOL_IDS[number]

// Tools that install software or delete files start switched off: an agent gets them only when
// the user turns them on in Settings > MCP.
export const MCP_TOOLS_OFF_BY_DEFAULT: readonly string[] = ['engine', 'folder']

export interface McpSettings {
  enabled: boolean
  // When true, an MCP-capable client connects over HTTP instead of the
  // skill being written to disk (mutually exclusive with skillMode: the
  // live protocol server is the "no skill" path).
  skillMode: boolean
  port: number
  // Random per-install token, sent as a bearer/header credential by both
  // the MCP transport and the skill scripts, so a skill script left behind
  // by a previous install (or another local process) can't drive the
  // control API without it.
  token: string
  tools: Record<McpToolId, boolean>
  // Only Templates tagged "MCP-made" can be changed by template-edit.
  restrictEditToMcpMade: boolean
  // How many of a Template's most recent benchmark runs to keep (1-20).
  // Older ones are trimmed on write. See toolBenchmark/toolDisplayBenchmark.
  maxBenchmarkHistory: number
}
export interface ReleaseAsset {
  name: string
  downloadUrl: string
  size: number
  // Backend variant this asset represents, derived from its filename (e.g.
  // "vulkan", "cuda-12.4", "rocm") -- see shared/backendType.ts. Only
  // populated on TrackedBackendRelease results.
  type?: string
  // Whether this specific variant is already installed for this backend --
  // and if so, whether it's the latest version or needs an update. Only
  // populated on TrackedBackendRelease results.
  status?: 'not-installed' | 'installed' | 'outdated'
}
export interface ReleaseInfo {
  tagName: string
  name: string
  url: string
  publishedAt: string
  isNewer?: boolean
  assets: ReleaseAsset[]
  error?: string
}
// 'stopping' = a Stop was requested and we're waiting for the process tree to
// die + the port to be released (Stop→Start race fix). The Start button is
// disabled and shows a spinner during this short window.
export type RunningStatus = 'idle' | 'running' | 'stopping' | 'error'
// A folder on the Templates page. Folders only group Templates for display;
// a Template's launch never depends on where it sits.
export interface TemplateFolder {
  id: string
  name: string
  parentId: string | null
}

export interface CardState {
  template: Template
  status: RunningStatus
  pid?: number
  expanded: boolean
  tempPort?: number
  // Set once a running Template's server answers; unset while the model loads.
  ready?: boolean
}

// Tracked backend repository (a fork of llama.cpp to watch for releases).
export interface TrackedBackend {
  id: string              // stable slug, e.g. "llama-cpp" or "beellama-cpp"
  repo: string            // "owner/repo"
  name: string            // display name e.g. "llama.cpp"
  folderName: string      // subfolder name under BACKEND_DIR for this backend
  // Folders that used to be this repo's under another tracker entry (a custom
  // entry made before the repo became built-in). Their contents are moved into
  // folderName, and a Template pinned to one of these names resolves here.
  legacyFolders?: string[]
  isDefault: boolean      // true for built-in entries (cannot be deleted)
  // Optional default options injected into the commands.json for select params,
  // keyed by the param arg name (e.g. "--cache-type-k").
  defaultOptions?: Record<string, string[]>
  // Parameters only this fork's llama-server accepts. Merged into the base
  // schema by category name (a missing category is appended).
  extraCommands?: CommandCategory[]
  // Absent means a llama.cpp-style release engine.
  engine?: EngineId
  kind?: InstallKind
  // Branch to follow. Absent means the repo's default branch, so an entry only
  // carries one when it was added from a link to some other branch.
  branch?: string
  // Set for an entry a fork card defines (see shared/engineCard.ts). It follows
  // the card: renamed, re-parametrised or removed with it.
  fromCard?: string
}

// How a llama.cpp-style engine is installed: release assets are downloaded as
// binaries, or the repository is cloned and compiled on this machine. Chosen
// per tracked engine.
export type EngineInstallMode = 'binary' | 'source'

// A build compiled from the repository, as found on disk.
export interface SourceBuild {
  type: string
  version: string
  commit: string | null
  // The extra CMake arguments it was compiled with; a rebuild reuses them.
  args: string[]
  // The GPU target it was compiled for (ROCm builds).
  gpuTarget?: string
  // The branch has moved on since this was compiled.
  outdated: boolean
}

export interface SourceStatus {
  gitAvailable: boolean
  remoteCommit: string | null
  builds: SourceBuild[]
}

// Update state of a git-installed engine (compared by release tag).
export interface GitEngineStatus {
  trackedId: string
  folderName: string
  installed: boolean
  localVersion: string | null
  latestTag: string | null
  // Card engines are not versioned by tag: the tip of the followed branch.
  latestCommit?: string | null
  updateAvailable: boolean
  error?: string
}

// Result of checking a single tracked backend for updates.
export interface TrackedBackendRelease extends ReleaseInfo {
  trackedId: string
  folderName: string
  // Set for git-installed engines, whose state is the clone, not assets.
  git?: GitEngineStatus
  // Set when the engine is checked in Build from Source mode.
  source?: SourceStatus
  // What is installed for this machine, whichever install method the engine is
  // currently set to.
  installedKinds?: InstalledBuildKinds
  // Set for a card engine that does not run on this system (the card's own wording,
  // e.g. "Linux only"); nothing is checked or offered for it.
  unsupportedOs?: string
  // Installs of a card engine that this system cannot run (made by another OS, or of an
  // engine this OS is not supported for), listed so they can be seen.
  otherInstalls?: { os: string | null; version: string }[]
  // Set when there is nothing to download for this engine: the repository has
  // no releases, or the entry follows a branch (binaries are not per branch).
  needsSource?: 'no-releases' | 'branch' | 'no-asset'
  // Builds installed here that were made for another operating system (a
  // shared engines folder on a dual-boot PC). They are not counted as
  // installed for this machine's assets, but can still be listed and removed.
  otherPlatform?: InstalledOtherPlatform[]
}

export interface InstalledBuildKinds {
  binary: boolean
  source: boolean
}

export interface InstalledOtherPlatform {
  type: string
  version: string
  platform: BuildPlatform
}

// Where Strata keeps its data (packs, MTP layer, models it downloads).
// 'global' shares one folder (and Strata's own user-wide settings) with every
// Strata install; 'isolated' gives XLM-Studio a private folder and settings.
export interface StrataDataSettings {
  mode: 'global' | 'isolated'
  // Global mode: explicit folder, or null for <engines folder>/Strata-data.
  dataDir: string | null
  // Isolated mode: the folder holding the data and Strata's private settings.
  isolatedDir: string | null
}
export interface StrataSettings {
  // git-update the clone before each launch (independent of the tracker).
  pullBeforeLaunch: boolean
  data: StrataDataSettings
  // Overrides page: forces --parallel (1-8) on every Strata Template. Null
  // leaves each Template's own value.
  parallelOverride: number | null
}

// Theme preference stored in settings.json.
export type ThemePref = 'system' | 'dark' | 'light'

// CPU hardware info used for thread slider bounds and recommended defaults.
export interface CpuInfo {
  physicalCores: number   // physical core count (not logical/hyperthreaded)
  logicalCores: number    // logical processor count (os.cpus().length)
  modelName: string       // CPU model string
}

// Speculative decoding mode exposed in the Advanced Parameters UI.
export type SpeculationMode = 'off' | 'mtp' | 'draft' | 'dspark'  // superseded by SpecMethod; kept for the stored detection-cache shape
// Full speculative-decoding tier system: native model-embedded MTP, external
// draft models, and EAGLE3/DSpark2/DFlash2 draft heads.
export type SpecMethod = 'off' | 'native-mtp' | 'draft-model' | 'eagle3' | 'dspark2' | 'dflash2' | 'lilicorr'
export interface SpecCandidate { tier: number; method: SpecMethod; label: string; path: string | null; name: string | null; reason: string }
export interface SpecDetectionResult { tier: number; method: SpecMethod; path?: string | null; reason?: string; candidates: SpecCandidate[]; error?: string }

// GGUF model metadata extracted from the file header.
export interface GgufMetadata {
  blockCount: number | null       // llama.block_count — GPU layer slider max
  contextLength: number | null    // llama.context_length — context slider max
  expertCount: number | null      // llama.expert_count — MoE expert slider max
  chatTemplate: string | null     // tokenizer.chat_template — Jinja editor
  hiddenSize: number | null       // llama.embedding_length — VRAM KV math
  kvHeads: number | null          // llama.attention.head_count_kv — VRAM KV math
  modelName: string | null        // general.name
  architecture: string | null     // general.architecture
  isMoe: boolean                  // derived: expert_count > 0 or expert tensors found
  fileSizeMB: number              // file size in MB for VRAM estimation
  // BPW-accurate VRAM math: full attention geometry + file type.
  headCount: number | null        // llama.attention.head_count — for head_dim = n_embd / n_head
  headCountKv: number | null      // alias of kvHeads (explicit name)
  keyLength: number | null        // llama.attention.key_length — explicit per-head K dim (overrides n_embd/n_head)
  valueLength: number | null      // llama.attention.value_length — explicit per-head V dim
  slidingWindow: number | null    // llama.attention.sliding_window — SWA layers cap KV at min(ctx, S)
  kvLoraRank: number | null       // llama.attention.kv_lora_rank — MLA (DeepSeek-V2/V3) compressed latent
  qkRopeHeadDim: number | null    // llama.attention.qk_rope_head_dim — MLA decoupled RoPE dim
  expertUsedCount: number | null  // llama.expert_used_count — active experts (speed only, not RAM)
  expertSharedCount: number | null // llama.expert_shared_count
  fileType: string | null         // general.file_type — dominant quant enum (e.g. "Q4_K_M", "F16")
  fileTypeValue: number | null    // numeric general.file_type enum (for BPW lookup)
  // `fileType` above is now the FILENAME-derived quant label
  // when the filename has a recognizable one (e.g. "...-UD-Q3_K_XL.gguf" ->
  // "Q3_K_XL"), since Unsloth's Dynamic/mixed quants can have an internal
  // general.file_type that legitimately disagrees with their own naming.
  // fileTypeInternal keeps the raw internal metadata value for reference/BPW
  // lookups (which need the ACTUAL dominant per-tensor type, not the
  // marketing label, for an accurate weight-memory estimate).
  fileTypeInternal: string | null
  // The filename-derived quant label, kept
  // separately (never used to override fileType above) purely so the UI can
  // show it alongside the authoritative internal value when they disagree —
  // see the Quant display in CmdParamsEditor.tsx.
  fileTypeFilenameHint: string | null
  vocabSize: number | null         // tokenizer vocabulary size — logits buffer estimate
  // Hybrid SSM/attention models (Qwen3-Next, Qwen3.5/3.8, gpt-oss) —
  // only every Nth layer (N = full_attention_interval) carries a KV cache.
  // The rest use linear-attention/RNN with constant-size state. Dividing the
  // layer count by this fixes the 3-4x KV overshoot for these architectures.
  fullAttentionInterval: number | null
  // Speculative decoding Tier 1 — whether this model's own GGUF metadata
  // declares an embedded Multi-Token-Prediction head (the
  // `{arch}.nextn_predict_layers` convention). A static fact of the model
  // file, extracted once as part of this same metadata parse/cache — never
  // re-scanned separately by the Speculative Decoding widget.
  hasNativeMtp: boolean
  // Set for .basalt packs: the pack carries its vision encoder.
  hasVision?: boolean
  // Strata validation of this file by each installed engine, cached with the
  // rest of the metadata.
  strata?: StrataModelInfo
  // One verdict per installed engine, keyed by the repo's backend key (''
  // while none is installed and the bundled snapshot answers). `strata` is
  // the best of them.
  strataEngines?: Record<string, StrataModelInfo>
  // What the file weighs, split into routed experts and the rest, for Strata's
  // memory estimate: from the tensor tables of every shard of a GGUF, or from
  // the section table of a .strata pack. Null while a shard is missing or the
  // file is not a model; undefined until it has been read.
  strataWeights?: StrataWeights | null
  // Set for a model split into shards: how many exist next to the file and how
  // many the set promises. fileSizeMB counts the ones that exist.
  shardsPresent?: number
  shardsTotal?: number
  // The per-layer token embedding table (the "n-gram" table, per_layer_token_embd) of a GGUF, in MB, summed over
  // its shards; 0 when it has none. It is a row lookup that stays on the CPU and is read from the file, so the
  // memory estimates leave it out of the weights. Undefined until read, and while a shard is missing.
  perLayerEmbdMB?: number
  error?: string
}

export interface StrataModelInfo {
  kind: StrataVerdictKind
  family?: string
  model?: string
  detail: string
  // Hash of the fingerprint table the verdict was computed against.
  tableHash: string
  // Backend key of the engine that gave this verdict (set on `strata`).
  engineKey?: string
  // The engine's setup takes --custom-label, so a file it does not install by name can run as a custom build.
  customBuilds?: boolean
}

// VRAM telemetry returned by the main process for the budgeting algorithm.
export interface VramInfo {
  freeVRAMMB: number       // free VRAM in MB (0 if unavailable)
  totalVRAMMB: number      // total VRAM in MB (0 if unavailable)
  hasNvidia: boolean       // whether an NVIDIA GPU was detected (legacy flag)
  gpuName: string | null   // full GPU model name (e.g. "AMD Radeon RX 9070 XT")
  vendor?: string | null   // "NVIDIA" | "AMD" | "Intel" | "Other" | null
  gpuType?: string | null  // "discrete" | "integrated" | null
  error?: string
}

// Polled system RAM figures. The guardrail reserve (shared/ramReserve.ts) is
// subtracted only before budgets use these; displays show them raw.
export interface SystemRamInfo {
  totalRAMMB: number
  freeRAMMB: number
}

// Sampling preset for the presets manager.
export interface SamplingPreset {
  id: string
  name: string
  isDefault: boolean    // true for the 3 hardcoded presets
  isStarred: boolean    // true for the main default preset
  values: {
    temperature?: number
    topK?: number
    topP?: number
    minP?: number
    repeatPenalty?: number
    presencePenalty?: number
  }
}

// Base URL Override settings.
// The override forces every launched backend onto a single configurable port
// (default 1234). Only the port number is user-editable; the URL is always
// `http://localhost:<port>/v1`. Optionally the server can bind to all
// interfaces (Serve on local network) and require an API key.
export interface BaseUrlOverride {
  enabled: boolean
  port: number                 // just the port number (e.g. 1234)
  serveOnLocalNetwork: boolean // when true, adds --host 0.0.0.0 to the server
  apiKeyEnabled: boolean       // when true, adds --api-key <apiKey> to the server
  apiKey: string               // the API key string
}

// KV Cache Checkpoints: saves each Template's llama-server slot (its KV
// cache) to disk on Stop and restores it on the next Start, so switching
// away from a Template and back doesn't re-read the whole prompt from
// scratch. See --slot-save-path and the /slots/N?action=save|restore
// endpoints, standard in llama.cpp since b3000.
// A Template's per-preset override for the global KV Cache Checkpoints
// switch (see KvCacheCheckpointSettings.enabled). 'follow' does whatever the
// global switch says; 'disabled'/'enabled' pin this Template's checkpointing
// off or on regardless of it.
export type CheckpointMode = 'follow' | 'disabled' | 'enabled'

// A Template's per-preset override for the global "Offload mmproj to RAM"
// switch (Overrides -> modelDefaults.mmprojOffloadToRam), same shape as
// CheckpointMode: 'follow' does whatever the global switch says; 'enabled'
// keeps this Template's multimodal projector in RAM (--no-mmproj-offload);
// 'disabled' lets it be offloaded to the GPU (llama-server's default, so no
// flag is emitted).
export type MmprojOffloadMode = 'follow' | 'disabled' | 'enabled'

export interface KvCacheCheckpointSettings {
  enabled: boolean
  // 'model': one checkpoint per model, shared across every Template that
  // loads it. 'model-template': one checkpoint per (model, Template) pair —
  // for setups that run the same model under different Templates for
  // different purposes (specialized agents, multi-agent setups on different
  // ports) and don't want them clobbering each other's cache.
  mode: 'model' | 'model-template'
  // When true, a checkpoint flagged redundant by the scan (see
  // findRedundantCheckpoints) is deleted immediately instead of waiting for
  // the user to hit the Overrides/Settings "Delete?" confirm button.
  autoDeleteRedundant: boolean
  externalFolders: string[]
  mainFolder: string | null
}

// One entry in the result of the redundant-checkpoint scan (main process's
// computeRedundantCheckpoints), as sent to the renderer.
export interface RedundantCheckpoint {
  file: string
  reason: string
  tokens: number | null
  modelName: string
  templateName: string
  mode: string
}
