import { ipcMain, dialog, shell, BrowserWindow, nativeTheme, session, clipboard, ClipboardItem, safeStorage } from 'electron'
import { SPEC_TIER_DEFS, type SpecTierDef } from '../shared/specTiers'
import {
  existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, chmodSync,
  unlinkSync, createWriteStream, statSync, rmdirSync, renameSync, promises as fsPromises,
  copyFileSync as fsCopyFileSync
} from 'fs'
import { join, extname, basename, dirname, resolve, isAbsolute } from 'path'
import { spawn, ChildProcess, exec, execFile } from 'child_process'
import https from 'https'
import http from 'http'
import { app } from 'electron'
import { extractZip } from './zipExtract'
import { initGithubToken, getGithubToken, saveGithubToken, clearGithubToken, githubTokenStatus } from './githubToken'
import net from 'net'
import type {
  ModelGroup, ModelEntry, MmprojFile, SpecDecodeSidecarFile, BackendVersion,
  CommandsSchema, TrackedBackend, TrackedBackendRelease, InstalledBuildKinds,
  ThemePref, ReleaseInfo, BaseUrlOverride, McpSettings, KvCacheCheckpointSettings, CheckpointMode,
  StrataSettings, StrataModelInfo, GitEngineStatus, InstalledOtherPlatform, EngineInstallMode, ChatTemplateContext
} from '../shared/types'
import { MCP_TOOL_IDS, MCP_TOOLS_OFF_BY_DEFAULT, type SpecMethod, type StrataCompanionFile } from '../shared/types'
import { extractBackendTypeFromAssetName } from '../shared/backendType'
import { compareBackendVersions, isComparableBackendVersion, selectLatestRelease } from '../shared/backendVersion'
import { BEELLAMA_BACKEND_KEY, TURBOQUANT_BACKEND_KEY } from '../shared/backendForks'
import { initPerfMonitor, registerPerfHandlers, startTracking, stopTracking, stopAllTracking, recordStrataLog, trackRequest } from './perfMonitor'
import { createReverseProxy, type ProxyTemplate, type ReverseProxy, type TrackRequest } from './reverseProxy'
import { freePort, gatewayPortFor } from './chatGateway'
import { createModelMemory, type MemoryModel } from './modelMemory'
import { createAgentHub, type AgentHub } from './agents/hub'
import { createCarriers, type Carriers } from './agents/carriers'
import dshBridgeSource from './agents/dshBridge.raw.mjs?raw'
import { pathToFileURL } from 'url'
import type { AgentMessagingSettings, AgentMessagingStatus } from '../shared/agentMessages'
import { initMcpLayer, registerMcpHandlers } from './mcpServer'
import { toolTemplateAction, launchCommandForId, toolBenchmark } from './mcpControl'
import { randomBytes } from 'crypto'
import { engineOf, engineDef, isBuiltinEngine, isEngineId, ENGINE_CHAT_UI_KEY, type EngineId } from '../shared/engines'
import { reservedSystemRam } from '../shared/ramReserve'
import { applyEngineMemoryLimit } from './engineLimits'
import { sendWindowsCtrlC } from './gracefulStop'
import { installCardEngine } from './cardInstall'
import { cardSdk, cardSdkKinds, cardSdkMin, cardSdkNote, mergeCardSdks, prepareCardSdk } from './cardSdk'
import { keepUnreadableSettings, lastGoodSettingsPath, readTextWithRetry, writeJsonAtomic, writeFileSyncAtomic, noteSettingsProblem } from './settingsGuard'
import { copyFileToClipboard } from './fileClipboard'
import { probeEngine, type EngineFacts } from './engineProbe'
import { readCardGuide, type CardSkillMachine, type CardSkillSources } from './cardSkill'
import { missingFromHelp } from '../shared/cardReport'
import { initEngineCards, listLoadedCards, customCardsDir, refreshEngineCards, engineCardOf, activeForkCards, builtinForkCards, activeEngineCards, nativeCardOf, cardForFolder, setCardTrackedFolders, scanCardEngine, buildCardSpawn } from './engineCards'
import { buildCardArgv, engineCommandsSchema, CARD_RELEASE_TYPE, cardEnv, cardInstallMode, cardPlatformsLabel, cardSupportsPlatform, cardUnsupportedMessage, cardLauncherCandidates, cardLauncherFile, findLauncher, pickCardAsset, DEFAULT_READY, type EngineCard } from '../shared/engineCard'
import type { CardCheckpoints, CardHttpSpec } from '../shared/cardLogic'
import { buildModelContext, buildSystemContext, emptyCardContext, type CardContext } from '../shared/cardContext'
import { automaticCheckpointArgs, isUnsetValue, overrideArgsFor } from '../shared/cardRules'
import { pinLimitMB, readRadianceModel } from './radianceModel'
import { defaultContextFor, globalOverrideValues } from '../shared/cardGlobals'
import { migrateHarnessSettings, templateModelId, type HarnessSettings } from '../shared/harnesses'
import { CUSTOM_ARGS_KEY, customArgsLaunchTokens } from '../shared/customArgs'
import { initHarnessManager, findCommand } from './harnesses'
import { assetMatchesHost } from '../shared/assetPlatform'
import { explainExitCode } from '../shared/exitCodes'
import { mmprojQuant, sortMmprojs } from '../shared/mmprojRank'
import { recordLog, clearLogStore, allLogs } from './logStore'
import { findSameNamedModel, findSameNamedMmproj } from '../shared/modelReconnect'
import { BUILD_TOOLS_LOG_ID, type LogLine } from '../shared/logSources'
import { parseRepoLink, pickBranch, branchSlug, trackedDisplayName, splitBuildArgs, buildLogId, sourceBuildType, sourceBuildTypesFor, isCudaType, cudaTypeVersion } from '../shared/sourceBuild'
import { findCudaRoot, setAppCudaFolder } from './cudaSdk'
import { mergeEngineFolder } from './engineFolders'
import { adoptLooseEngines, adoptOldLayout, type AdoptDeps, type AdoptReport } from './engineAdopt'
import { buildAppFromSource, latestCommit, readBuildInfo, silentInstallPlan } from './appUpdate'
import { ensureNode } from './nodeToolchain'
import { cloneOsOf, WORK_DIRNAME } from './workDirs'
import { mergeDefaultTracked, mergeCardEntries } from '../shared/trackedMerge'
import { setBackendKeyAliases } from '../shared/backendPin'
import { NATIVE_PLATFORM, BACKEND_TYPE_MARKER, platformOfBuildDir, installVersionName } from './buildPlatform'
import { buildStrataArgv, strataInfoFor, strataLaunchSource, strataTableHash, strataVerdict, strataVerdictWithName, strataWeightsFromFingerprint, bestStrataInfo, STRATA_NO_TABLE, type StrataTable, type StrataFingerprint, type StrataVerdict } from '../shared/strata'
import { fingerprintGguf, ggufFirstShard, ggufPresentShards, ggufSetSize } from './ggufTensors'
import { groupShardedModels, modelEntryHasPath, parseShardName, shardName } from '../shared/ggufShards'
import { resolveAppIcon } from './appIcon'
import { parseFamilyTags, parseStrataCatalog, type StrataCatalog } from './strataCatalog'
import { removeStrataRunScripts, type StrataRef } from './strataCleanup'
import { readStrataPack, strataImportPlan } from './strataPack'
import { basaltPackFileCount, readBasaltPack } from './basaltPack'
import { engineDir, listForkDirs, setLlamaFamily } from './engineFamily'
import { backupMetadata, removeMetadataBackupEntries, removeMetadataBackups, restoreMetadata } from './metadataBackup'
import { describeModelFolder, deleteModelFolder } from './modelFolderDelete'
import { repoHost, repoName as nameOfRepo, repoOwner, repoWebUrl } from '../shared/repoSlug'
import { isRadFile, readRadFacts } from './radPack'
import { configFileYaml, configModelName } from '../shared/engineConfigFile'
import { openGateway, closeGateways, isGatewayPort, type ChatUiRequest } from './chatUi'
import { createAutoUpdateRunner } from './autoUpdateRunner'
import { allowFramedEngineUi } from './framedEngineUi'
import { basaltFacts, groupBasaltParts, isBasaltFile, parseBasaltPartName } from '../shared/basaltPack'
import { isStrataPackFile, strataPackBaseline, strataPackFamily, strataPackFamilyFromHints, strataPackMetadata, strataPackRole, strataPackWeights, strataVerdictFromPlan } from '../shared/strataPack'
import { resolvePinned, canonicalKey } from '../shared/backendPin'
import { resolveVariants, variantGroups, type LatestInfo, type DuplicateGroup, type VariantFacts } from '../shared/engineVariants'
import { pickEngineType, matchEngineType } from '../shared/engineInstall'
import { oldInstallVerdict, pinNamesInstall, DEFAULT_ENGINE_CLEANUP, type EngineCleanupSettings, type InstallRef, type PinRef } from '../shared/engineCleanup'
import { writeInstallMarker, readInstallMarker, isAppInstall, installFacts, setInstallKept, isKeptInstall, setInstallTracking } from './installMarker'
import { prepareDrafting, runStep, setupDrafterArgs, splitDrafter, venvPython, runConfigPath, customRunConfigPath, withSlotSavePath, writeConfigAtomic } from './strataDrafting'
import { LineAssembler } from './lineAssembler'
import {
  STRATA_DATA_DIRNAME, DEFAULT_STRATA_DATA, strataLauncherName, looksLikeStrataClone, strataSourceDir, gitAvailable,
  gitEngineVersionLabel, gitVersionLabel, readHeadCommit, baseTagOf, compareTags, latestRemoteTag, updateGitEngine, githubCloneUrl, cloneGitEngine,
  probeRepoEngine, readRememberedDataDir, resolveStrataData, buildStrataSpawn, strataModuleFile, strataModuleReader,
  gitEngineInstances, instanceForOs, instanceToCopy, instanceNameFor, cloneGitEngineFrom, strataManagedRocmEnv, withoutStrataServerArg, type StrataSpawnSpec
} from './strataEngine'
import { prepareBuildTools, installBuildTools, initBuildToolsState, buildToolsStatus, invalidateBuildToolsCaches, toolPresent, type ToolsPlanStatus, type ToolsContext } from './buildTools'
import { TOOL_LABELS } from '../shared/buildTools'
import { findInstalledRocm, rocmSdkDir, type RocmChannel } from './rocmSdk'
import { syncManagedPath } from './toolEnv'
import { ROCM_GPUS, gfxForGpuName, rocmGpu, type RocmSdkSource } from '../shared/rocm'
import { cudaScore, rocmScore, type GpuScores } from '../shared/gpuScore'
import { initDataSync, dataSyncStatus, folderProblem, syncActive, readSharedSettings, writeSharedSettings, forThisMachine, fromThisMachine, readUiPrefs, writeUiPrefs } from './dataSync'
import { overlayShared, type DataSyncConfig } from '../shared/dataSync'
import { initWatchdog, armWatchdog, disarmWatchdog, preferAsOomVictim, recordEngines, killLeftoverEngines } from './watchdog'
import { describeRun } from './runOn'
import {
  buildFromSource, detectToolchain, repoBranches, remoteBranchCommit, scanSourceBuilds, installedBuildKinds, pruneSupersededBuilds, isSourceBuildDir, engineRuntimeEnv, readSourceMarker,
  workDirs, type BuildPhase, isStaleCmakeLine
} from './sourceBuild'

const APP_ROOT = app.isPackaged ? join(app.getPath('userData')) : join(process.cwd())
const MODELS_DIR    = join(APP_ROOT, 'models')
// Templates, engine cards, monitoring history and personal settings; the shared data folder when one is on.
const DATA_ROOT = initDataSync(APP_ROOT)
const TEMPLATES_DIR = join(DATA_ROOT, 'templates')
const BACKEND_DIR   = join(APP_ROOT, 'engines')
const CHECKPOINTS_DIR = join(APP_ROOT, 'KV-Checkpoints')
// The index lives next to settings.json rather than inside CHECKPOINTS_DIR
// itself -- the checkpoint FILES can live in an external folder the user
// picks (see resolveCheckpointFolder), but the metadata that makes a .bin
// file mean anything (which model/Template it belongs to, its saved token
// count) needs one stable location that survives that folder changing.
const CHECKPOINTS_INDEX_PATH = join(APP_ROOT, 'kv-checkpoints-index.json')
const SETTINGS_PATH = join(APP_ROOT, 'settings.json')
// Persisted GGUF metadata cache so metadata is available instantly
// whenever the user accesses a model (no re-extraction on every view).
const METADATA_CACHE_PATH = join(APP_ROOT, 'metadata-cache.json')
// The cache is disk-persisted with NO
// schema check, so entries written before a metadata field was added (e.g.
// `fullAttentionInterval`, added for hybrid SSM/attention models like
// Qwen3.5/3.6/Next) get served forever as-is — the field is simply absent
// (undefined), every KV-cache formula's `|| 1` fallback silently kicks in,
// and the "divide by full_attention_interval" fix has no visible effect for
// any model that was already scanned before the fix shipped. Bump this
// whenever a field is added to the extracted metadata shape, and the cache
// read below will treat mismatched/missing-version entries as stale and
// transparently re-extract instead of serving the incomplete old object.
const METADATA_SCHEMA_VERSION = 5
for (const dir of [MODELS_DIR, TEMPLATES_DIR, BACKEND_DIR, CHECKPOINTS_DIR]) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

// --------------------------------------------------------------------------
// GGUF metadata cache (load/save + in-memory mirror)
// --------------------------------------------------------------------------
// The cache is keyed by absolute model file path. On `list-models`, we diff the
// set of currently-detected model files against the cache: extract metadata for
// any new files (fire-and-forget), and delete entries for files that no longer
// exist. This way the metadata is always ready when the user opens a template.
let metadataCache: Record<string, any> = {}
function loadMetadataCache(): void {
  try {
    if (existsSync(METADATA_CACHE_PATH)) {
      metadataCache = JSON.parse(readFileSync(METADATA_CACHE_PATH, 'utf-8'))
      if (!metadataCache || typeof metadataCache !== 'object' || Array.isArray(metadataCache)) metadataCache = {}
    }
  } catch { metadataCache = {} }
}
async function modelFolders(): Promise<string[]> {
  return [MODELS_DIR, ...(await loadSettings()).externalModelFolders]
}
let backupTimer: ReturnType<typeof setTimeout> | null = null
let backupChain: Promise<unknown> = Promise.resolve()
function scheduleMetadataBackup(): void {
  if (backupTimer) return
  backupTimer = setTimeout(() => {
    backupTimer = null
    backupChain = backupChain.then(async () => backupMetadata(await modelFolders(), metadataCache)).catch(() => {})
  }, 2000)
}
function saveMetadataCache(): void {
  try { writeFileSync(METADATA_CACHE_PATH, JSON.stringify(metadataCache, null, 2)) } catch {}
  scheduleMetadataBackup()
}
loadMetadataCache()

// --------------------------------------------------------------------------
// KV Cache Checkpoints index (load/save + in-memory mirror)
// --------------------------------------------------------------------------
// One entry per saved slot file, keyed by its absolute path. `mode` records
// which naming scheme the file was saved under (independent of the current
// setting, since the user can switch modes after checkpoints already
// exist -- see computeRedundantCheckpoints).
interface CheckpointIndexEntry {
  tokens: number | null
  modelPath: string
  templateId: string
  templateName: string
  mode: 'model' | 'model-template'
  savedAt: number
}
let checkpointIndex: Record<string, CheckpointIndexEntry> = {}
function loadCheckpointIndex(): void {
  try {
    if (existsSync(CHECKPOINTS_INDEX_PATH)) {
      checkpointIndex = JSON.parse(readFileSync(CHECKPOINTS_INDEX_PATH, 'utf-8'))
      if (!checkpointIndex || typeof checkpointIndex !== 'object' || Array.isArray(checkpointIndex)) checkpointIndex = {}
    }
  } catch { checkpointIndex = {} }
}
function saveCheckpointIndex(): void {
  try { writeFileSync(CHECKPOINTS_INDEX_PATH, JSON.stringify(checkpointIndex, null, 2)) } catch {}
}
loadCheckpointIndex()

// --------------------------------------------------------------------------
// Tracked backends — built-in defaults
// --------------------------------------------------------------------------
// The parameters and KV cache type lists of the two built-in forks come from their cards
// (resources/engine-cards/turboquant.json, beellama.json) when the entries are merged.
const DEFAULT_TRACKED: TrackedBackend[] = [
  {
    id: 'llama-cpp',
    repo: 'ggml-org/llama.cpp',
    name: 'llama.cpp',
    folderName: 'llama.cpp',
    isDefault: true
  },
  {
    id: 'atomic-llama-cpp-turboquant',
    repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant',
    name: 'atomic-llama-cpp-turboquant',
    folderName: TURBOQUANT_BACKEND_KEY,
    isDefault: true
  },
  {
    id: 'beellama-cpp',
    repo: 'Anbeeld/beellama.cpp',
    name: 'beellama.cpp',
    folderName: BEELLAMA_BACKEND_KEY,
    isDefault: true
  },
  // Strata is installed as a git clone into <engines folder>/Strata/Strata.
  {
    id: 'strata',
    repo: 'Niko1221/Strata',
    name: 'Strata',
    folderName: 'Strata',
    isDefault: true,
    engine: 'strata',
    kind: 'git'
  }
]



// Filesystem-safe folder name for a "owner/repo" tracked backend, guaranteed
// not to collide with anything in `taken`. ggml-org/llama.cpp keeps the bare
// repo name (matching the built-in official entry's folder) -- every other
// repo folds the owner in, because most llama.cpp forks keep the exact
// upstream repo name instead of renaming it. Extracting two different forks
// (or a fork and upstream) into the same folder means "clean up old
// versions" after updating ONE of them can silently delete the OTHER's
// files (their build numbers are unrelated but get compared as if they
// were the same backend's version history), and its own update check ends
// up comparing against whatever's left behind in that shared folder.
// A branch other than the default is appended as "@branch": the same repo on
// two branches is two engines with unrelated builds.
function backendFolderNameFor(repo: string, taken: Set<string>, branch?: string): string {
  const [owner, repoName] = [repoOwner(repo), nameOfRepo(repo)]
  const isOfficial = (owner || '').toLowerCase() === 'ggml-org' && (repoName || '').toLowerCase() === 'llama.cpp'
  let base = isOfficial ? repoName : `${repoName}-${owner}`
  base = base.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '') || 'backend'
  if (branch) base += `@${branchSlug(branch)}`
  let folderName = base
  let n = 2
  while (taken.has(folderName)) { folderName = `${base}-${n}`; n++ }
  return folderName
}

// Repairs any pre-existing folder collision among already-saved tracked
// backends (see backendFolderNameFor above for why one can happen) --
// pure and order-stable so it's safe to run on every settings load instead
// of needing a one-time persisted migration. Built-ins always keep their
// folder name; a custom entry that collides with one (or with another
// custom entry processed earlier) gets moved to an owner-disambiguated
// name. An entry that isn't actually colliding with anything is returned
// unchanged, so this never renames an already-fine custom backend.
function dedupeTrackedBackendFolders(tracked: TrackedBackend[]): TrackedBackend[] {
  const seen = new Set<string>()
  for (const t of tracked) if (t.isDefault) seen.add(t.folderName.toLowerCase())
  return tracked.map(t => {
    if (t.isDefault) return t
    const key = t.folderName.toLowerCase()
    if (!seen.has(key)) { seen.add(key); return t }
    const folderName = backendFolderNameFor(t.repo, seen, t.branch)
    seen.add(folderName)
    return { ...t, folderName }
  })
}

// --------------------------------------------------------------------------
// Settings persistence
// --------------------------------------------------------------------------
interface AppSettings {
  externalModelFolders: string[]
  externalBackendFolders: string[]
  mainModelFolder: string | null
  mainBackendFolder: string | null
  theme: ThemePref
  trackedBackends: TrackedBackend[]
  modelDefaults?: { autoFitEnabled: boolean; autoFitContextLength: number; guardrailFreeGB: number; useCurrentMemState?: boolean; moeOffloadStrategy?: 'offload' | 'max'; autoFitUse2xIncrements?: boolean; autoFitYarnAutoScale?: boolean; autoEnableMmproj?: boolean; mmprojOffloadToRam?: boolean; cpuThreadsOverrideEnabled?: boolean; cpuThreadsOverridePercent?: number; parallelOverrideEnabled?: boolean; parallelInferenceMode?: 'unified' | 'separate'; parallelOverrideValue?: number; parallelOverrideValueDense?: number; parallelOverrideValueMoe?: number; defaultContextDense?: number; defaultContextDenseMax?: boolean; defaultContextMoe?: number; defaultContextMoeMax?: boolean; defaultContextDense2x?: boolean; defaultContextMoe2x?: boolean; perfMaxSessions?: number; autoOpenChatUI?: boolean }
  baseUrlOverride?: BaseUrlOverride
  // Harness Manager: coding-agent harnesses that get an XLM Studio provider.
  harnesses?: HarnessSettings
  samplingPresets?: any[]
  starredPresetId?: string
  mcp?: McpSettings
  globalBackend?: { backendKey: string; backendVersion: string; backendType?: string | null } | null
  // The global selection of every engine other than llama.cpp (which keeps
  // using globalBackend): which repo's install new templates follow.
  globalEngineBackends?: Partial<Record<EngineId, { backendKey: string }>>
  autoUpdateTrackedEngines?: boolean
  // What happens to engine files (see shared/engineCleanup.ts).
  engineCleanup?: EngineCleanupSettings
  // What the Engine Tracker last said is newest, per tracker folder, so installs can be
  // called old without a network check.
  engineLatest?: Record<string, LatestInfo>
  // XLM Studio's own update: build newer commits automatically, and the installer built last.
  appUpdateAuto?: boolean
  appUpdateReady?: { commit: string; installer: string } | null
  // The commit whose installer was last started at launch, so one that fails is not retried forever.
  appUpdateTried?: string | null
  // Install method per tracked engine id; an engine without an entry is downloaded as a binary.
  engineInstallModes?: Record<string, EngineInstallMode>
  // Update the build tools (git, CMake, compiler, GPU SDK) before a build when
  // a newer version is available.
  autoUpdateBuildTools?: boolean
  // Put the build tools the app installs into its own folders on the user's PATH.
  buildToolsOnPath?: boolean
  // Git engines (Strata) whose instance for an OS was made from another OS's once ("<trackedId>:<os>"),
  // so one that is deleted afterwards is not made again.
  seededGitInstances?: string[]
  // Where the ROCm SDK for AMD GPUs is downloaded from.
  rocmChannel?: RocmChannel
  // Whether the ROCm SDK is downloaded as a tarball or installed with pip.
  rocmSource?: RocmSdkSource
  strata?: StrataSettings
  launchOnStartup?: boolean
  autostartMainTemplates?: boolean
  // Reopen the app, and a crashed Main Template, when it dies without being closed.
  keepOpen?: boolean
  // Hold the Templates' ports and start or switch models by the name a request asks for.
  reverseProxy?: boolean
  // One model at a time through the reverse proxy, even when more would fit in memory.
  soleRun?: boolean
  // Minutes a model in use keeps its turn after a request, before another may replace it; 0 for none.
  queueTimeoutMinutes?: number
  // Minutes a model loaded on request may sit unused before it is unloaded; 0 keeps it.
  idleUnloadMinutes?: number
  dataSync?: DataSyncConfig
  // Card order of the Harness Manager.
  harnessOrder?: string[]
  kvCacheCheckpoints?: KvCacheCheckpointSettings
  // Override fields of card engines: engine id -> field id -> value. An absent
  // or null field forces nothing.
  engineOverrides?: Record<string, Record<string, unknown>>
}

// Default Base URL Override: enabled by default, port 1234, no LAN, no API key.
// The override URL is always http://localhost:<port>/v1.
const DEFAULT_BASE_URL_OVERRIDE: BaseUrlOverride = {
  enabled: true,
  port: 1234,
  serveOnLocalNetwork: false,
  apiKeyEnabled: false,
  apiKey: ''
}

// Migrate a (possibly legacy) baseUrlOverride object to the new schema.
// Legacy format: { enabled: boolean, url: string }
// New format:     { enabled, port, serveOnLocalNetwork, apiKeyEnabled, apiKey }
//
// The override defaults to ON. Legacy users who had the old default
// (enabled=false) are migrated to enabled=true so they pick up the new
// default behaviour. Users on the new format keep their explicit enabled choice.
function migrateBaseUrlOverride(raw: any): BaseUrlOverride {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BASE_URL_OVERRIDE }
  // Legacy: had a `url` field instead of `port`.
  if (raw.port === undefined && raw.url !== undefined) {
    let port = DEFAULT_BASE_URL_OVERRIDE.port
    try {
      const u = new URL(raw.url)
      if (u.port) {
        const p = parseInt(u.port, 10)
        if (p > 0 && p < 65536) port = p
      }
    } catch {}
    return {
      enabled: true,  // new default: ON for legacy migrations
      port,
      serveOnLocalNetwork: raw.serveOnLocalNetwork ?? false,
      apiKeyEnabled: raw.apiKeyEnabled ?? false,
      apiKey: raw.apiKey ?? ''
    }
  }
  return {
    enabled: raw.enabled ?? DEFAULT_BASE_URL_OVERRIDE.enabled,
    port: Math.max(1, Math.min(65535, Number(raw.port) || DEFAULT_BASE_URL_OVERRIDE.port)),
    serveOnLocalNetwork: !!raw.serveOnLocalNetwork,
    apiKeyEnabled: !!raw.apiKeyEnabled,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : ''
  }
}

// Off by default -- automatic checkpoint save/restore currently corrupts
// or fails against known llama-server versions (see the kv-checkpoints
// restore/save error logging above), so a fresh install shouldn't silently
// depend on it until that's sorted out. Existing users who already
// enabled it keep their choice via migrateKvCacheCheckpoints's `??`.
const DEFAULT_KV_CACHE_CHECKPOINTS: KvCacheCheckpointSettings = {
  enabled: false,
  mode: 'model',
  autoDeleteRedundant: false,
  externalFolders: [],
  mainFolder: null
}

// Migrate a (possibly missing/partial) kvCacheCheckpoints settings blob.
function migrateKvCacheCheckpoints(raw: any): KvCacheCheckpointSettings {
  return {
    enabled: raw?.enabled ?? DEFAULT_KV_CACHE_CHECKPOINTS.enabled,
    mode: raw?.mode === 'model-template' ? 'model-template' : 'model',
    autoDeleteRedundant: !!raw?.autoDeleteRedundant,
    externalFolders: Array.isArray(raw?.externalFolders) ? raw.externalFolders : [],
    mainFolder: typeof raw?.mainFolder === 'string' ? raw.mainFolder : null
  }
}

const DEFAULT_SETTINGS: AppSettings = {
  externalModelFolders: [],
  externalBackendFolders: [],
  mainModelFolder: null,
  mainBackendFolder: null,
  theme: 'system',
  trackedBackends: DEFAULT_TRACKED,
  modelDefaults: { autoFitEnabled: true, autoFitContextLength: 60000, guardrailFreeGB: 0.5, useCurrentMemState: true, moeOffloadStrategy: 'max' /* default: MAX GPU layers + force MoE experts to CPU */, autoFitUse2xIncrements: false, autoFitYarnAutoScale: false, autoEnableMmproj: true, mmprojOffloadToRam: true, cpuThreadsOverrideEnabled: false, cpuThreadsOverridePercent: 50, parallelOverrideEnabled: false, parallelInferenceMode: 'unified', parallelOverrideValue: 4, parallelOverrideValueDense: 4, parallelOverrideValueMoe: 4, defaultContextDense: 32768, defaultContextDenseMax: false, defaultContextMoe: 65536, defaultContextMoeMax: true, defaultContextDense2x: false, defaultContextMoe2x: false, perfMaxSessions: 20, autoOpenChatUI: false },
  baseUrlOverride: { ...DEFAULT_BASE_URL_OVERRIDE },
  samplingPresets: [],
  starredPresetId: 'lm-studio',
  globalBackend: null,
  globalEngineBackends: {},
  autoUpdateTrackedEngines: true,
  engineCleanup: { ...DEFAULT_ENGINE_CLEANUP },
  engineLatest: {},
  appUpdateAuto: false,
  appUpdateReady: null,
  appUpdateTried: null,
  engineInstallModes: {},
  autoUpdateBuildTools: true,
  buildToolsOnPath: false,
  seededGitInstances: [],
  rocmChannel: 'stable',
  rocmSource: 'tarball',
  strata: { pullBeforeLaunch: false, parallelOverride: null, data: { ...DEFAULT_STRATA_DATA } },
  mcp: {
    enabled: true,
    skillMode: false,
    port: 5757,
    token: randomBytes(24).toString('hex'),
    tools: Object.fromEntries(MCP_TOOL_IDS.map(id => [id, !MCP_TOOLS_OFF_BY_DEFAULT.includes(id)])) as Record<typeof MCP_TOOL_IDS[number], boolean>,
    restrictEditToMcpMade: false,
    maxBenchmarkHistory: 5
  },
  launchOnStartup: false,
  autostartMainTemplates: false,
  reverseProxy: true,
  idleUnloadMinutes: 30,
  queueTimeoutMinutes: 5,
  kvCacheCheckpoints: { ...DEFAULT_KV_CACHE_CHECKPOINTS },
  engineOverrides: {},
  harnesses: migrateHarnessSettings(null)
}

function migrateEngineOverrides(raw: any): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [engine, fields] of Object.entries(raw)) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
    const clean: Record<string, unknown> = {}
    for (const [id, v] of Object.entries(fields as Record<string, unknown>)) if (v !== null && v !== undefined && v !== '') clean[id] = v
    if (Object.keys(clean).length > 0) out[engine] = clean
  }
  return out
}

function migrateStrataSettings(raw: any): StrataSettings {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null)
  return {
    pullBeforeLaunch: typeof raw?.pullBeforeLaunch === 'boolean' ? raw.pullBeforeLaunch : false,
    parallelOverride: Number.isInteger(raw?.parallelOverride) && raw.parallelOverride >= 1 ? raw.parallelOverride : null,
    data: {
      mode: raw?.data?.mode === 'isolated' ? 'isolated' : 'global',
      dataDir: str(raw?.data?.dataDir),
      isolatedDir: str(raw?.data?.isolatedDir)
    }
  }
}

function migrateGlobalEngineBackends(raw: any): Partial<Record<EngineId, { backendKey: string }>> {
  const out: Partial<Record<EngineId, { backendKey: string }>> = {}
  if (raw && typeof raw === 'object') {
    for (const id of Object.keys(raw)) {
      if (id !== 'llama.cpp' && isEngineId(id) && typeof raw[id]?.backendKey === 'string') out[id as EngineId] = { backendKey: raw[id].backendKey }
    }
  }
  return out
}

// Merge a (possibly missing/partial/legacy) mcp settings blob with defaults.
// A fresh random token is generated once and then kept stable across
// restarts (persisted in settings.json) so any already-written skill
// scripts keep working without regenerating them.
function migrateMcpSettings(raw: any): McpSettings {
  const fallbackToken = randomBytes(24).toString('hex')
  const tools: Record<string, boolean> = {}
  for (const id of MCP_TOOL_IDS) {
    // A tool that was renamed keeps the switch the user set under its old name.
    const old = id === 'info-engines' ? 'info-backends' : undefined
    const saved = raw?.tools && typeof raw.tools[id] === 'boolean' ? raw.tools[id] : old && typeof raw?.tools?.[old] === 'boolean' ? raw.tools[old] : !MCP_TOOLS_OFF_BY_DEFAULT.includes(id)
    tools[id] = saved
  }
  return {
    enabled: raw?.enabled ?? true,
    skillMode: !!raw?.skillMode,
    port: (Number.isInteger(raw?.port) && raw.port > 0 && raw.port < 65536) ? raw.port : 5757,
    token: typeof raw?.token === 'string' && raw.token.length >= 16 ? raw.token : fallbackToken,
    tools: tools as Record<typeof MCP_TOOL_IDS[number], boolean>,
    restrictEditToMcpMade: raw?.restrictEditToMcpMade ?? false,
    maxBenchmarkHistory: (Number.isInteger(raw?.maxBenchmarkHistory) && raw.maxBenchmarkHistory >= 1 && raw.maxBenchmarkHistory <= 20) ? raw.maxBenchmarkHistory : 5
  }
}

// The install method used to be one global setting; an engine without a stored
// choice of its own follows the old value so an existing install keeps working.
function migrateEngineInstallModes(data: any, tracked: TrackedBackend[]): Record<string, EngineInstallMode> {
  const modes: Record<string, EngineInstallMode> = {}
  if (data.engineInstallModes && typeof data.engineInstallModes === 'object') {
    for (const [id, mode] of Object.entries(data.engineInstallModes)) {
      if (mode === 'source' || mode === 'binary') modes[id] = mode
    }
  } else if (data.engineInstallMode === 'source') {
    for (const t of tracked) if (t.kind !== 'git') modes[t.id] = 'source'
  }
  return modes
}

function installModeOf(s: AppSettings, t: TrackedBackend): EngineInstallMode {
  if (t.kind === 'git' && !isBuiltinEngine(engineOf(t))) {
    const stored = s.engineInstallModes?.[t.id]
    return cardInstallMode(engineCardOf(engineOf(t)), t, stored === 'source' || stored === 'binary' ? stored : undefined)
  }
  return s.engineInstallModes?.[t.id] === 'source' ? 'source' : 'binary'
}

function migrateEngineCleanup(raw: any): EngineCleanupSettings {
  return {
    removeFilesWithTracker: raw?.removeFilesWithTracker !== false,
    keepPinnedVersions: raw?.keepPinnedVersions === true,
    keepForManualCleanup: raw?.keepForManualCleanup === true
  }
}

function migrateEngineLatest(raw: any): Record<string, LatestInfo> {
  const out: Record<string, LatestInfo> = {}
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, any>)) {
      const tag = typeof v?.tag === 'string' && v.tag ? v.tag : null
      const commit = typeof v?.commit === 'string' && v.commit ? v.commit : null
      if (tag || commit) out[k] = { tag, commit }
    }
  }
  return out
}

// Everything the raw settings.json data becomes before it can serve the app. Throws when a
// field cannot be migrated, so the caller can fall back on the mirror instead of losing
// everything.
function mergedSettings(data: any): AppSettings {
  // Merge with defaults so new fields are always present.
  const tracked = Array.isArray(data.trackedBackends) && data.trackedBackends.length > 0
    ? data.trackedBackends
    : DEFAULT_TRACKED
  // Built-in entries always exist and always carry their current schema
  // overrides (stored copies from older versions would otherwise go stale).
  // A custom entry for the same repo (added by hand before it became
  // built-in) is promoted in place, keeping its folder so installed
  // binaries and pinned templates still resolve.
  const merged = mergeDefaultTracked(tracked, DEFAULT_TRACKED)
  // Forks and engines that cards define join the list and follow their card.
  const dedupedTracked = dedupeTrackedBackendFolders(mergeCardEntries(merged, { forks: activeForkCards(), engines: activeEngineCards(), builtinForks: new Set(builtinForkCards().map(f => f.id)) }, backendFolderNameFor))
  setBackendKeyAliases(dedupedTracked)
  setCardTrackedFolders(dedupedTracked)
  setLlamaFamily(dedupedTracked)
  // Where the CUDA toolkit the app installs on Linux is looked for.
  setAppCudaFolder(typeof data.mainBackendFolder === 'string' && existsSync(data.mainBackendFolder) ? data.mainBackendFolder : BACKEND_DIR)
  return {
    externalModelFolders: Array.isArray(data.externalModelFolders) ? data.externalModelFolders : [],
    externalBackendFolders: Array.isArray(data.externalBackendFolders) ? data.externalBackendFolders : [],
    mainModelFolder: typeof data.mainModelFolder === 'string' ? data.mainModelFolder : null,
    mainBackendFolder: typeof data.mainBackendFolder === 'string' ? data.mainBackendFolder : null,
    theme: (['system', 'dark', 'light'].includes(data.theme) ? data.theme : 'system') as ThemePref,
    trackedBackends: dedupedTracked,
    modelDefaults: {
      autoFitEnabled: data.modelDefaults?.autoFitEnabled ?? DEFAULT_SETTINGS.modelDefaults!.autoFitEnabled,
      autoFitContextLength: data.modelDefaults?.autoFitContextLength ?? DEFAULT_SETTINGS.modelDefaults!.autoFitContextLength,
      guardrailFreeGB: data.modelDefaults?.guardrailFreeGB ?? DEFAULT_SETTINGS.modelDefaults!.guardrailFreeGB,
      useCurrentMemState: data.modelDefaults?.useCurrentMemState ?? DEFAULT_SETTINGS.modelDefaults!.useCurrentMemState,
      // Respect a saved value; otherwise fall back to the CURRENT default
      // (DEFAULT_SETTINGS), not a hardcoded literal - so bumping the
      // default above reaches everyone without a saved value, not just a
      // fresh install.
      moeOffloadStrategy: (data.modelDefaults?.moeOffloadStrategy === 'offload' || data.modelDefaults?.moeOffloadStrategy === 'max')
        ? data.modelDefaults.moeOffloadStrategy
        : DEFAULT_SETTINGS.modelDefaults!.moeOffloadStrategy,
      // 2x-increment context-slider lock + YaRN auto-scaling override.
      autoFitUse2xIncrements: data.modelDefaults?.autoFitUse2xIncrements ?? false,
      autoFitYarnAutoScale: data.modelDefaults?.autoFitYarnAutoScale ?? false,
      // Settings toggle: "Enable Multimodal Projector automatically in
      // new Template if mmproj was detected" - ON by default.
      autoEnableMmproj: data.modelDefaults?.autoEnableMmproj ?? true,
      // Overrides: "Global offload mmproj to RAM" -- keeps the multimodal
      // projector out of VRAM (--no-mmproj-offload). ON by default.
      mmprojOffloadToRam: data.modelDefaults?.mmprojOffloadToRam ?? true,
      // "Recommended CPU Threads override" - off by default (uses the
      // built-in 50%-of-physical-cores default), value 50% when enabled.
      cpuThreadsOverrideEnabled: data.modelDefaults?.cpuThreadsOverrideEnabled ?? false,
      cpuThreadsOverridePercent: data.modelDefaults?.cpuThreadsOverridePercent ?? 50,
      // Overrides tab -> "Parallel Inference" block.
      parallelOverrideEnabled: data.modelDefaults?.parallelOverrideEnabled ?? false,
      parallelInferenceMode: (data.modelDefaults?.parallelInferenceMode === 'separate') ? 'separate' : 'unified',
      parallelOverrideValue: data.modelDefaults?.parallelOverrideValue ?? 4,
      parallelOverrideValueDense: data.modelDefaults?.parallelOverrideValueDense ?? 4,
      parallelOverrideValueMoe: data.modelDefaults?.parallelOverrideValueMoe ?? 4,
      defaultContextDense: data.modelDefaults?.defaultContextDense ?? 32768,
      defaultContextDenseMax: data.modelDefaults?.defaultContextDenseMax ?? false,
      defaultContextMoe: data.modelDefaults?.defaultContextMoe ?? 65536,
      defaultContextMoeMax: data.modelDefaults?.defaultContextMoeMax ?? true,
      defaultContextDense2x: data.modelDefaults?.defaultContextDense2x ?? false,
      defaultContextMoe2x: data.modelDefaults?.defaultContextMoe2x ?? false,
      perfMaxSessions: data.modelDefaults?.perfMaxSessions ?? 20,
      // "Open Chat UI automatically on Template startup" - off by default.
      // Chat UI mode/API Only mode as a per-Template choice was removed;
      // the bundled webui is always available (never passes --no-webui),
      // "Open Chat" is always offered once running, and this is the only
      // remaining control over whether it pops open BY ITSELF on startup.
      autoOpenChatUI: data.modelDefaults?.autoOpenChatUI ?? false
    },
    baseUrlOverride: migrateBaseUrlOverride(data.baseUrlOverride),
    samplingPresets: Array.isArray(data.samplingPresets) ? data.samplingPresets : [],
    starredPresetId: typeof data.starredPresetId === 'string' ? data.starredPresetId : 'lm-studio',
    globalBackend: (data.globalBackend && typeof data.globalBackend.backendKey === 'string')
      ? { backendKey: data.globalBackend.backendKey, backendVersion: data.globalBackend.backendVersion, backendType: data.globalBackend.backendType ?? null }
      : null,
    globalEngineBackends: migrateGlobalEngineBackends(data.globalEngineBackends),
    // A saved choice is kept; settings with none take the default (on).
    autoUpdateTrackedEngines: typeof data.autoUpdateTrackedEngines === 'boolean' ? data.autoUpdateTrackedEngines : DEFAULT_SETTINGS.autoUpdateTrackedEngines,
    engineCleanup: migrateEngineCleanup(data.engineCleanup),
    engineLatest: migrateEngineLatest(data.engineLatest),
    appUpdateAuto: !!data.appUpdateAuto,
    appUpdateTried: typeof data.appUpdateTried === 'string' ? data.appUpdateTried : null,
    appUpdateReady: data.appUpdateReady && typeof data.appUpdateReady.commit === 'string' && typeof data.appUpdateReady.installer === 'string' ? { commit: data.appUpdateReady.commit, installer: data.appUpdateReady.installer } : null,
    engineInstallModes: migrateEngineInstallModes(data, dedupedTracked),
    autoUpdateBuildTools: data.autoUpdateBuildTools !== false,
    buildToolsOnPath: data.buildToolsOnPath === true,
    seededGitInstances: Array.isArray(data.seededGitInstances) ? data.seededGitInstances.filter((x: unknown): x is string => typeof x === 'string') : [],
    rocmChannel: data.rocmChannel === 'nightly' ? 'nightly' : 'stable',
    rocmSource: data.rocmSource === 'pip' ? 'pip' : 'tarball',
    strata: migrateStrataSettings(data.strata),
    mcp: migrateMcpSettings(data.mcp),
    launchOnStartup: !!data.launchOnStartup,
    autostartMainTemplates: !!data.autostartMainTemplates,
    keepOpen: !!data.keepOpen,
    reverseProxy: data.reverseProxy !== false,
    soleRun: !!data.soleRun,
    idleUnloadMinutes: Number.isFinite(data.idleUnloadMinutes) && data.idleUnloadMinutes >= 0 ? data.idleUnloadMinutes : 30,
    queueTimeoutMinutes: Number.isFinite(data.queueTimeoutMinutes) && data.queueTimeoutMinutes >= 0 ? data.queueTimeoutMinutes : 5,
    ...(data.dataSync ? { dataSync: data.dataSync } : {}),
    ...(Array.isArray(data.harnessOrder) ? { harnessOrder: data.harnessOrder.filter((x: unknown): x is string => typeof x === 'string') } : {}),
    kvCacheCheckpoints: migrateKvCacheCheckpoints(data.kvCacheCheckpoints),
    engineOverrides: migrateEngineOverrides(data.engineOverrides),
    harnesses: migrateHarnessSettings(data.harnesses)
  }
}

let mirroredThisRun = false

async function loadSettings(): Promise<AppSettings> {
  const own = await loadOwnSettings()
  const shared = readSharedSettings()
  return shared ? mergedSettings(overlayShared(own, shared)) : own
}
async function loadOwnSettings(): Promise<AppSettings> {
  if (!existsSync(SETTINGS_PATH)) {
    // A settings.json that vanished behind the app's back (an update closing it, a sync
    // client) is recovered from the mirror rather than treated as a fresh install.
    const mirror = lastGoodSettingsPath(SETTINGS_PATH)
    if (existsSync(mirror)) {
      try {
        const restored = mergedSettings(JSON.parse(await readTextWithRetry(mirror)))
        const why = 'settings.json was missing; the last settings that saved cleanly were restored from ' + mirror
        console.error(why)
        await noteSettingsProblem(SETTINGS_PATH, why)
        return restored
      } catch {}
    }
    return { ...DEFAULT_SETTINGS }
  }
  let data: any = null
  let failed = ''
  let text = ''
  try {
    text = await readTextWithRetry(SETTINGS_PATH)
    data = JSON.parse(text)
    if (typeof data !== 'object' || data === null) failed = 'settings.json did not contain a settings object'
  } catch (err) {
    failed = (err as Error)?.message ?? String(err)
  }
  if (!failed) {
    try {
      const s = mergedSettings(data)
      // Once per run, mirror the file that just loaded so even a session that never
      // saves (or whose saves all fail) leaves a good copy for the next start.
      if (!mirroredThisRun) {
        mirroredThisRun = true
        try { await writeJsonAtomic(lastGoodSettingsPath(SETTINGS_PATH), text) } catch {}
      }
      return s
    }
    catch (err) { failed = (err as Error)?.message ?? String(err) }
  }
  // The defaults the next save would write over this file mean everything the person set
  // is gone, so the file is kept, the reason recorded (a packaged app's console.error at
  // startup goes nowhere), and the mirror takes its place.
  const kept = await keepUnreadableSettings(SETTINGS_PATH)
  const why = `settings.json could not be read (${failed})${kept ? `; a copy was kept as ${kept}` : ''}`
  console.error(why)
  await noteSettingsProblem(SETTINGS_PATH, why)
  try {
    const s = mergedSettings(JSON.parse(await readTextWithRetry(lastGoodSettingsPath(SETTINGS_PATH))))
    console.error(`the last settings that saved cleanly were restored from ${lastGoodSettingsPath(SETTINGS_PATH)}`)
    return s
  } catch (err) {
    console.error(`the mirror could not be restored either (${(err as Error)?.message ?? err}); using defaults`)
    return { ...DEFAULT_SETTINGS }
  }
}
// Set once the harness manager exists; Settings changes (the Base URL
// Override, AutoFit) can change what it writes, so every save nudges it.
let harnessSync: (() => void) | null = null
let reverseProxy: ReverseProxy | null = null
let modelMemory: ReturnType<typeof createModelMemory> | null = null
let agentHub: AgentHub | null = null
let carriers: Carriers | null = null
// Set once models can be started, so a request is never taken before it can be served.
let proxyStarted = false
let proxySyncTimer: ReturnType<typeof setTimeout> | null = null
// The ports the reverse proxy holds follow the Templates, the settings and what is running.
function syncProxy(): void {
  if (!proxyStarted) return
  if (proxySyncTimer) clearTimeout(proxySyncTimer)
  proxySyncTimer = setTimeout(() => void reverseProxy?.sync(), 200)
}
async function saveSettings(s: AppSettings): Promise<void> {
  setLlamaFamily(s.trackedBackends)
  // With a data folder on, the local file keeps the shared keys it had before, so turning the
  // folder off brings this system's own settings back.
  let local: any = null
  try { local = JSON.parse(readFileSync(SETTINGS_PATH, 'utf-8')) } catch { /* none yet */ }
  if (syncActive()) writeSharedSettings(s as unknown as Record<string, unknown>)
  const own = syncActive() ? overlayShared(s, local ?? {}) : { ...s }
  // Only the Data Sync handler changes this, straight in the file.
  if (local?.dataSync) own.dataSync = local.dataSync
  const text = JSON.stringify(own, null, 2)
  try {
    await writeJsonAtomic(SETTINGS_PATH, text)
  } catch {
    // A target that keeps rejecting the rename still gets the plain write it used to have.
    await fsPromises.writeFile(SETTINGS_PATH, text)
  }
  // The mirror lets a later unreadable file fall back on the last settings that saved
  // cleanly instead of the defaults; failing to update it is not worth failing a save.
  try { await writeJsonAtomic(lastGoodSettingsPath(SETTINGS_PATH), text) } catch {}
  harnessSync?.()
  syncProxy()
}

// Electron's login-item registration is OS-level (registry key / plist /
// autostart .desktop file) and persists independently of settings.json, so
// this is called both whenever the user flips the switch and once at
// startup to re-assert it -- packaging changes (e.g. the exe moving after
// an update) can otherwise leave the OS-level entry pointing at a stale path.
function applyLoginItemSettings(enabled: boolean): void {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled })
  } catch (err) {
    console.error('[startup] Failed to update login item settings:', err)
  }
}

function isSafePath(base: string, target: string): boolean {
  return resolve(target).startsWith(resolve(base))
}

// Resolve the effective "main" model folder (starred external folder, else default).
async function resolveMainModelFolder(): Promise<string> {
  const s = await loadSettings()
  if (s.mainModelFolder && existsSync(s.mainModelFolder)) return s.mainModelFolder
  return MODELS_DIR
}
async function resolveMainBackendFolder(): Promise<string> {
  const s = await loadSettings()
  return s.mainBackendFolder && existsSync(s.mainBackendFolder) ? s.mainBackendFolder : BACKEND_DIR
}
// Makes the PATH match the "Add build tools to PATH" setting: the newest ROCm SDK
// in the engines folder when it is on, nothing of the app's when it is off. With
// the setting off it leaves the PATH alone unless `undo` says it was just turned off.
async function syncBuildToolsPath(undo = false): Promise<string | null> {
  const s = await loadSettings()
  if (!s.buildToolsOnPath && !undo) return null
  const rootDir = await resolveMainBackendFolder()
  const sdk = s.buildToolsOnPath ? findInstalledRocm(rootDir) : null
  return syncManagedPath(rocmSdkDir(rootDir), sdk ? { dirs: [join(sdk.root, 'bin')], vars: { HIP_PATH: sdk.root, ROCM_PATH: sdk.root } } : null)
}
// Resolve the effective checkpoint folder (starred external folder, else the
// default CHECKPOINTS_DIR), creating it on first use the same way the
// default model/backend/template folders are ensured at startup -- an
// external folder the user picked is assumed to already exist.
async function resolveCheckpointFolder(): Promise<string> {
  const s = await loadSettings()
  const mainFolder = s.kvCacheCheckpoints?.mainFolder
  if (mainFolder && existsSync(mainFolder)) return mainFolder
  if (!existsSync(CHECKPOINTS_DIR)) mkdirSync(CHECKPOINTS_DIR, { recursive: true })
  return CHECKPOINTS_DIR
}

// All backend roots to scan: default BACKEND_DIR + external backend folders.
async function backendRoots(): Promise<{ dir: string; external: boolean }[]> {
  const s = await loadSettings()
  const roots: { dir: string; external: boolean }[] = [{ dir: BACKEND_DIR, external: false }]
  for (const f of s.externalBackendFolders) {
    if (existsSync(f)) roots.push({ dir: f, external: true })
  }
  return roots
}

// The roots with the starred folder first. An engine's update writes to the
// starred root's clone (resolveMainBackendFolder), so the clone the engine's
// update state is read from must be that same one: with clones in several
// roots, the first-scanned one can be an install no update ever touches, and
// the engine then looks outdated forever.
async function mainFirstBackendRoots(): Promise<{ dir: string; external: boolean }[]> {
  const main = resolve(await resolveMainBackendFolder())
  const roots = await backendRoots()
  return [...roots.filter(r => resolve(r.dir) === main), ...roots.filter(r => resolve(r.dir) !== main)]
}

// `port` is the Template's; `enginePort` is where the engine listens, another one behind the reverse proxy.
const runningProcesses = new Map<string, { proc: ChildProcess; port: number; enginePort: number; proxied: boolean; byQueue: boolean; restore?: Promise<void>; measured?: Promise<void>; modelPath?: string; templateName?: string; checkpointsActive?: boolean; checkpointFile?: string; checkpointDirectory?: string; checkpoints?: CardCheckpoints; apiKey?: string; engine?: EngineId; cloneDir?: string; dir?: string; contextSize?: number; vision?: boolean }>
let sharedChatWindow: BrowserWindow | null = null

// Per-model flags so we only emit each "important" app-log event once per run.
const serverReadyFlags = new Map<string, boolean>()
// The model is loaded and answering: until then a started Template shows as loading.
function markReady(id: string): void {
  serverReadyFlags.set(id, true)
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) win.webContents.send('model-ready', { id })
  })
}
const modelLoadingFlags = new Map<string, boolean>()

// Emit an app-level meta log into the same `server-log` stream
// consumed by the Logs view. These appear with a left blue bar + faint tint so
// the user can spot lifecycle / generation / chat / error events at a glance,
// on top of the raw llama-server stdout/stderr.
function emitAppLog(id: string, name: string, line: string): void {
  sendServerLog({ id, name, stream: 'app', line, ts: Date.now() })
}

// The one way a line reaches the Logs view: kept for the `logs` MCP tool, then sent to every window.
function sendServerLog(entry: Omit<LogLine, 'seq'>): void {
  recordLog(entry)
  BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('server-log', entry) })
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', (err: any) => {
      if (err.code === 'EADDRINUSE') resolve(false)
      else resolve(true)
    })
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, '127.0.0.1')
  })
}

// ---------------------------------------------------------------------------
// Robust process termination (feature: stop/start race fix)
// ---------------------------------------------------------------------------
// Problem: `proc.kill()` (SIGTERM) returns immediately but the OS takes a
// moment to actually tear down the process and release its listening socket.
// On Windows, SIGTERM is not supported and Node falls back to TerminateProcess
// on the *parent* only — child processes spawned by llama-server keep the
// port alive, so a rapid Stop→Start hits "port already in use" and the only
// recovery is killing XLM Studio from Task Manager.
//
// Solution: terminate the whole process tree (Windows: `taskkill /F /T /PID`,
// POSIX: SIGKILL to the negative group id after detaching into its own group),
// then poll the port until it's free (or a timeout). This makes Stop→Start
// reliable without orphaned children.
// graceMs: ask the engine to exit first (SIGTERM to the process group on
// POSIX, Ctrl+C on Windows) and give it that long before the force kill.
// llama.cpp saves its prompt cache and closes its slots on that request; Strata
// releases tens of GB of pinned RAM when it is allowed to shut down cleanly.
// How long an engine gets to exit by itself before it is killed: a card engine
// says so in its card, llama.cpp gets a short fixed one.
const LLAMA_STOP_GRACE_MS = 5000

function stopGrace(engine: EngineId | undefined, strataMs: number): { graceMs: number } | undefined {
  if (engine === 'strata') return { graceMs: strataMs }
  if (!engine || engine === 'llama.cpp') return { graceMs: LLAMA_STOP_GRACE_MS }
  const grace = engineDef(engine).card?.launch.stop?.graceMs
  return grace ? { graceMs: Math.min(grace, strataMs) } : undefined
}

function killProcessTree(proc: ChildProcess, opts?: { graceMs?: number }): Promise<void> {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null || proc.signalCode) {
      resolve()
      return
    }
    const pid = proc.pid
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    // Resolve as soon as the process actually exits.
    proc.once('exit', done)

    if (process.platform === 'win32') {
      const hardKill = () => {
        if (settled) return
        // /F = force, /T = kill the whole process tree (children included).
        exec(`taskkill /F /T /PID ${pid}`, { timeout: 5000 }, () => {
          // taskkill returns non-zero if the process is already gone - ignore.
          // Give the OS a beat to release the socket.
          setTimeout(done, 200)
        })
      }
      if (opts?.graceMs && pid) {
        // The helper's own start-up counts against the grace.
        void sendWindowsCtrlC(pid).then(sent => { if (!sent) hardKill() })
        setTimeout(hardKill, opts.graceMs)
      } else {
        hardKill()
      }
    } else {
      const hardKill = () => {
        try {
          // Try sending SIGKILL to the whole process group first (covers children).
          if (pid) {
            try { process.kill(-pid, 'SIGKILL') } catch { /* group may not exist */ }
            try { proc.kill('SIGKILL') } catch { /* already dead */ }
          }
        } catch {
          try { proc.kill('SIGKILL') } catch {}
        }
        setTimeout(done, 200)
      }
      if (opts?.graceMs && pid) {
        try { process.kill(-pid, 'SIGTERM') } catch { try { proc.kill('SIGTERM') } catch {} }
        setTimeout(() => { if (!settled) hardKill() }, opts.graceMs)
      } else {
        hardKill()
      }
    }
    // Hard safety net so we never hang the IPC handler.
    setTimeout(done, (opts?.graceMs ?? 0) + 6000)
  })
}

// Poll a port until it's free (or the timeout elapses). llama-server releases
// the listening socket shortly after the process exits, but not instantly —
// this is the key to making rapid Stop→Start work.
async function waitForPortFree(port: number, timeoutMs = 8000, intervalMs = 100): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await isPortAvailable(port)) return true
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return false
}

// --------------------------------------------------------------------------
// Model helpers — smart grouping (LM Studio style)
// --------------------------------------------------------------------------
const MODEL_EXTS = ['.gguf', '.bin', '.ggml']
const MMPROJ_REGEX = /mmproj/i

// Full speculative-decoding tier system. Higher tier = better/newer method,
// and a higher tier always wins when multiple are detected (T5 > T1, T2 > T1,
// etc.) — see classifySpecTier's ordering below, which checks the highest
// tiers FIRST so a compound filename like "Qwen-DFlash2-mtp-draft.gguf"
// (containing both a T5 and a T2 signal) is correctly classified as T5, not
// accidentally matched by the more generic "draft"/"mtp" substring first.
// Classify a SIDECAR filename by its highest-tier keyword match. Checked in
// descending tier order (6 down to 2) so a compound name matches its
// highest-tier signal first.
function classifySidecarFilename(name: string): SpecTierDef | null {
  const lower = name.toLowerCase()
  if (/lili-?corr/.test(lower)) return SPEC_TIER_DEFS[6]
  if (/dflash2|dflash/.test(lower)) return SPEC_TIER_DEFS[5]
  if (/dspark2|dspark/.test(lower)) return SPEC_TIER_DEFS[4]
  if (/eagle/.test(lower)) return SPEC_TIER_DEFS[3]
  if (/draft|mtp/.test(lower)) return SPEC_TIER_DEFS[2]
  return null
}
// A filename keyword match alone isn't enough — a genuine
// full-size model can legitimately have "MTP" in its OWN name to advertise
// that it has a built-in Native MTP head (e.g. "Qwen3.6-35B-A3B-MTP.gguf"),
// and without a size check that model would get misclassified as a T2
// "Draft Model" SIDECAR for every other model in the same folder. Real
// sidecar draft/speculative heads are lightweight — a small fraction of a
// base model's size — so only trust the filename match when the file is
// also small enough to plausibly BE a sidecar, not a full model.
const SIDECAR_MAX_SIZE_MB = 4096  // 4 GB — generous upper bound for a draft/speculative head
function isSpecDecodeSidecarFile(name: string, sizeBytes: number): boolean {
  const lower = name.toLowerCase()
  if (!MODEL_EXTS.includes(extname(lower))) return false
  if (classifySidecarFilename(name) === null) return false
  return sizeBytes <= SIDECAR_MAX_SIZE_MB * 1024 * 1024
}

// Whether the model's own GGUF metadata declares an embedded
// Multi-Token-Prediction head — a static fact of the model file, detected
// here as part of the same metadata-KV walk get-gguf-metadata already does
// for every other field, and cached alongside the rest of that metadata
// rather than via a separate file scan. The canonical signal is the
// `{arch}.nextn_predict_layers` metadata key; `multi_token_prediction` is a
// secondary alias some converters use.
function detectHasNativeMtp(metaKv: Record<string, any>): boolean {
  for (const k of Object.keys(metaKv)) {
    if (k.includes('nextn_predict_layers') || k.includes('multi_token_prediction')) {
      const v = metaKv[k]
      if (typeof v === 'number') return v > 0
      if (typeof v === 'boolean') return v
      if (typeof v === 'string') return v !== '0' && v.toLowerCase() !== 'false'
      return true
    }
  }
  return false
}

// Substring-based scan — detect "mmproj" ANYWHERE in the filename,
// not just at the beginning. Allows files like "modelname-mmproj-BF16.gguf".
function isMmprojFile(name: string): boolean {
  const lower = name.toLowerCase()
  return MMPROJ_REGEX.test(name) && MODEL_EXTS.includes(extname(lower))
}

// The Vision and Engram files of a Strata model: kept with the folder, never listed as models.
function isStrataCompanionFile(name: string): boolean {
  return isStrataPackFile(name) && strataPackRole(name) !== 'model'
}

function isModelFile(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.endsWith('.tmp')) return false
  // A .basalt pack is a model of Basalt and its forks (every part is listed here; part 1 stands for the pack).
  if (isBasaltFile(lower)) return true
  // A format an engine card adds (Radiance's .rad).
  if (isRadFile(lower)) return true
  // A Strata pack is a model unless it is a file that belongs to one (Vision, Engram).
  if (isStrataPackFile(lower)) return strataPackRole(lower) === 'model'
  // No longer excludes spec-decode sidecars here — that
  // now needs the file's SIZE too (see isSpecDecodeSidecarFile above), which
  // isn't available from a filename alone. scanModelFolder below does the
  // full name+size classification itself.
  return MODEL_EXTS.includes(extname(lower)) && !isMmprojFile(lower)
}

// The parts of a .basalt pack are one model: part 1 is the file the engine takes, and how many
// files the pack has is in its header.
async function groupBasaltModels(files: ModelEntry[]): Promise<ModelEntry[]> {
  if (!files.some(f => isBasaltFile(f.name))) return files
  const counts = new Map<string, number>()
  await Promise.all(files.filter(f => parseBasaltPartName(f.name)?.index === 1).map(async f => {
    const n = await basaltPackFileCount(f.path)
    if (n !== undefined) counts.set(f.path, n)
  }))
  return groupBasaltParts(files, first => counts.get(first.path))
}

// Scan a single folder (non-recursive): collect model files + mmproj file +
// speculative-decoding sidecar files.
async function scanModelFolder(folderPath: string, external: boolean): Promise<ModelGroup | null> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fsPromises.readdir(folderPath, { withFileTypes: true })
  } catch {
    return null
  }
  const models: ModelEntry[] = []
  const mmprojFiles: MmprojFile[] = []
  // Sidecar speculative-decoding files — kept separate from `models` (so the
  // Template Model File dropdown never shows them) but still returned to the
  // renderer (so the Models tab can show them, non-interactively, inside
  // their folder — same treatment as mmproj).
  const specDecodeSidecars: SpecDecodeSidecarFile[] = []
  const strataCompanions: StrataCompanionFile[] = []
  for (const e of entries) {
    if (!e.isFile()) continue
    if (isStrataCompanionFile(e.name)) {
      try {
        const st = await fsPromises.stat(join(folderPath, e.name))
        strataCompanions.push({ name: e.name, path: join(folderPath, e.name), size: st.size, role: strataPackRole(e.name) as 'vision' | 'engram' })
      } catch {}
      continue
    }
    if (isMmprojFile(e.name)) {
      try {
        const st = await fsPromises.stat(join(folderPath, e.name))
        const quant = mmprojQuant(e.name)
        mmprojFiles.push({ name: e.name, path: join(folderPath, e.name), size: st.size, ...(quant ? { quant } : {}) })
      } catch {}
      continue
    }
    if (!isModelFile(e.name)) continue
    try {
      const st = await fsPromises.stat(join(folderPath, e.name))
      const tierDef = classifySidecarFilename(e.name)
      if (tierDef && isSpecDecodeSidecarFile(e.name, st.size)) {
        specDecodeSidecars.push({ name: e.name, path: join(folderPath, e.name), size: st.size, tier: tierDef.tier, method: tierDef.method, label: tierDef.label })
      } else {
        models.push({ name: e.name, path: join(folderPath, e.name), size: st.size })
      }
    } catch {}
  }
  // Every projector is kept, the most precise first; that one is the default.
  const mmprojs = sortMmprojs(mmprojFiles)
  const mmproj: MmprojFile | null = mmprojs[0] ?? null
  if (models.length === 0 && !mmproj && specDecodeSidecars.length === 0 && strataCompanions.length === 0) return null
  // The shards of a split model are one model, not several.
  const grouped = await groupBasaltModels(groupShardedModels(models))
  const modelSize = grouped.reduce((a, m) => a + m.size, 0)
  const mmprojSize = mmproj ? mmproj.size : 0
  return {
    folder: basename(folderPath),
    folderPath,
    external,
    models: grouped,
    mmproj,
    mmprojs,
    specDecodeSidecars,
    strataCompanions,
    totalSize: modelSize + mmprojSize + strataCompanions.reduce((a, c) => a + c.size, 0),
    modelSize
  }
}

// Scan a model root recursively: a root contains model folders, each folder is a group.
// Mirrors the LM-Studio layout described in the spec:
//   StorageFolder / ModelFolder / model.gguf (+ mmproj.gguf)
async function scanModelRoot(rootDir: string, rootExternal: boolean): Promise<ModelGroup[]> {
  const groups: ModelGroup[] = []
  const looseModels: ModelEntry[] = []
  const looseCompanions: StrataCompanionFile[] = []
  let topEntries: import('fs').Dirent[]
  try {
    topEntries = await fsPromises.readdir(rootDir, { withFileTypes: true })
  } catch {
    return groups
  }
  for (const e of topEntries) {
    if (e.isDirectory()) {
      const subPath = join(rootDir, e.name)
      const g = await scanModelFolder(subPath, rootExternal)
      if (g) groups.push(g)
    } else if (isStrataCompanionFile(e.name)) {
      try {
        const st = await fsPromises.stat(join(rootDir, e.name))
        looseCompanions.push({ name: e.name, path: join(rootDir, e.name), size: st.size, role: strataPackRole(e.name) as 'vision' | 'engram' })
      } catch {}
    } else if (isModelFile(e.name)) {
      // Loose model file at the root of the storage folder — wrap it as its own group
      // using the storage folder name, so it still appears in the list.
      try {
        const st = await fsPromises.stat(join(rootDir, e.name))
        const tierDef = classifySidecarFilename(e.name)
        const isSidecar = tierDef && isSpecDecodeSidecarFile(e.name, st.size)
        if (isSidecar && tierDef) {
          groups.push({
            folder: basename(rootDir),
            folderPath: rootDir,
            external: rootExternal,
            models: [],
            mmproj: null,
            mmprojs: [],
            specDecodeSidecars: [{ name: e.name, path: join(rootDir, e.name), size: st.size, tier: tierDef.tier, method: tierDef.method, label: tierDef.label }],
            strataCompanions: [],
            totalSize: st.size,
            modelSize: 0
          })
        } else {
          looseModels.push({ name: e.name, path: join(rootDir, e.name), size: st.size })
        }
      } catch {}
    }
  }
  // Loose shards of one model share a single entry.
  for (const model of await groupBasaltModels(groupShardedModels(looseModels))) {
    groups.push({
      folder: basename(rootDir),
      folderPath: rootDir,
      external: rootExternal,
      models: [model],
      mmproj: null,
      mmprojs: [],
      specDecodeSidecars: [],
      strataCompanions: isStrataPackFile(model.name) ? looseCompanions : [],
      totalSize: model.size + (isStrataPackFile(model.name) ? looseCompanions.reduce((a, c) => a + c.size, 0) : 0),
      modelSize: model.size
    })
  }
  // Companions with no pack beside them still show, so they are not lost from the list.
  if (looseCompanions.length && !looseModels.some(m => isStrataPackFile(m.name))) {
    groups.push({
      folder: basename(rootDir), folderPath: rootDir, external: rootExternal, models: [], mmproj: null, mmprojs: [],
      specDecodeSidecars: [], strataCompanions: looseCompanions, totalSize: looseCompanions.reduce((a, c) => a + c.size, 0), modelSize: 0
    })
  }
  return groups
}

// --------------------------------------------------------------------------
// Backend discovery — resilient deep `build/bin/` search
// --------------------------------------------------------------------------
const SERVER_NAMES = process.platform === 'win32'
  ? ['llama-server.exe', 'llama-server', 'main.exe', 'main', 'server.exe', 'server']
  : ['llama-server', 'main', 'server']

// Sibling files that indicate a real backend directory (not a stray copy).
const SIBLING_HINTS = ['ggml.dll', 'llama.dll', 'ggml-metal.dll', 'llama-server.exe', 'llama-server', 'main.exe', 'main']

// GPU runtime backend libraries llama.cpp ships as a loadable ggml backend
// next to the server exe. Their presence is authoritative for which GPU API
// a build talks to (unlike the fork/version display name, which is
// free-form and often carries no runtime hint at all, e.g. a TurboQuant
// build named only after its own fork). Linux/macOS ship the same libs as
// lib*.so instead of *.dll.
const RUNTIME_LIB_NAMES: Record<'cuda' | 'rocm' | 'vulkan', string[]> = {
  cuda: ['ggml-cuda.dll', 'libggml-cuda.so'],
  rocm: ['ggml-hip.dll', 'libggml-hip.so'],
  vulkan: ['ggml-vulkan.dll', 'libggml-vulkan.so']
}

// Scan a backend's exe directory for the GPU runtime libraries above,
// returning the subset actually present (usually zero or one, but a build
// can ship more than one backend for the user to pick between at runtime).
function detectRuntimeLibs(dir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(dir).map(n => n.toLowerCase())
  } catch {
    return []
  }
  const found: string[] = []
  for (const list of Object.values(RUNTIME_LIB_NAMES)) {
    for (const lib of list) {
      if (names.includes(lib)) found.push(lib)
    }
  }
  return found
}

// llama-gguf binary names (for native metadata extraction).
const GGUF_TOOL_NAMES = process.platform === 'win32'
  ? ['llama-gguf.exe', 'llama-gguf', 'gguf.exe', 'gguf']
  : ['llama-gguf', 'gguf']

interface DiscoveredExe {
  exeAbs: string   // absolute path to the executable
  dir: string      // directory containing the exe (cwd)
  exeName: string  // just the filename
}

// Like discoverBackendExe, but a build made for another OS is not an install
// that can run here (a Linux "llama-server" would otherwise match on Windows).
function discoverNativeExe(dir: string): DiscoveredExe | null {
  const found = discoverBackendExe(dir)
  return found && platformOfBuildDir(dir) === NATIVE_PLATFORM ? found : null
}

function discoverBackendExe(dir: string, depth = 0, maxDepth = 6): DiscoveredExe | null {
  if (depth > maxDepth) return null
  let entries: import('fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  // 1. Look for a target binary directly in this directory.
  for (const f of entries) {
    if (f.isFile() && SERVER_NAMES.includes(f.name.toLowerCase())) {
      // Validate: require at least one sibling hint (dll or another known binary).
      const hasSibling = entries.some(s => s.isFile() && s.name !== f.name && SIBLING_HINTS.includes(s.name.toLowerCase()))
      if (hasSibling || depth > 0) {
        return { exeAbs: join(dir, f.name), dir, exeName: f.name }
      }
      // Root-level lone binary still accepted as last resort.
      return { exeAbs: join(dir, f.name), dir, exeName: f.name }
    }
  }
  // 2. Depth-first recursion into subdirectories.
  for (const f of entries) {
    if (f.isDirectory()) {
      const sub = discoverBackendExe(join(dir, f.name), depth + 1, maxDepth)
      if (sub) return sub
    }
  }
  return null
}

// --------------------------------------------------------------------------
// Native GGUF metadata extraction via llama-gguf tool
// --------------------------------------------------------------------------
// Spawns the `llama-gguf` binary (shipped with llama.cpp backends) to dump
// model metadata. This uses the native gguf_init_from_file() C implementation,
// guaranteeing 100% correct parsing for any GGUF file, regardless of version
// or converter quirks.
//
// The tool may be invoked several ways depending on the llama.cpp version:
//   llama-gguf --model <path>              (bare; prints general info)
//   llama-gguf --model <path> --help-model (explicit metadata dump)
//   gguf <path>                             (legacy positional arg)
// We try each in turn and parse whichever produces useful key/value lines.

// Generic recursive search for a named tool binary inside a backend version dir.
// The gguf tool is often nested in build/bin/ (same as llama-server), so a
// flat top-level scan wouldn't find it. This walks up to 6 levels.
function discoverToolByName(dir: string, names: string[], depth = 0, maxDepth = 6): string | null {
  if (depth > maxDepth) return null
  let entries: import('fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const f of entries) {
    if (f.isFile() && names.includes(f.name.toLowerCase())) {
      return join(dir, f.name)
    }
  }
  for (const f of entries) {
    if (f.isDirectory()) {
      const sub = discoverToolByName(join(dir, f.name), names, depth + 1, maxDepth)
      if (sub) return sub
    }
  }
  return null
}

async function findGgufTool(): Promise<string | null> {
  const roots = await backendRoots()
  for (const root of roots) {
    try {
      for (const fk of listForkDirs(root.dir)) {
        let versions: import('fs').Dirent[]
        try {
          versions = readdirSync(fk.dir, { withFileTypes: true })
        } catch { continue }
        for (const verDir of versions) {
          if (!verDir.isDirectory() || verDir.name.startsWith('.') || fk.exclude.has(verDir.name.toLowerCase())) continue
          const dir = join(fk.dir, verDir.name)
          // Recursive search — finds the tool even when nested in build/bin/.
          const found = discoverToolByName(dir, GGUF_TOOL_NAMES)
          if (found) return found
        }
      }
    } catch {}
  }
  return null
}

// Run the native gguf tool with a given argument set, returning combined stdout.
function runToolArgs(toolPath: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(toolPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: dirname(toolPath),
      env: engineRuntimeEnv(dirname(toolPath)),
      windowsHide: true,
      timeout: 15000
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d) => { stdout += d.toString() })
    child.stderr?.on('data', (d) => { stderr += d.toString() })
    child.on('error', () => resolve({ stdout: '', stderr: String('spawn error'), code: -1 }))
    child.on('exit', (code) => resolve({ stdout, stderr, code }))
  })
}

// Try several known invocations of the native gguf tool and return the first
// output that looks like metadata (contains a "general.architecture" or
// "llama." / "general." key). This is resilient across llama.cpp versions.
async function runGgufTool(ggufToolPath: string, modelPath: string): Promise<string> {
  const attempts: { label: string; args: string[] }[] = [
    { label: '--help-model', args: ['--model', modelPath, '--help-model'] },
    { label: 'bare',        args: ['--model', modelPath] },
    { label: 'positional',  args: [modelPath] },
    { label: 'info',        args: ['--model', modelPath, '--info'] }
  ]
  for (const a of attempts) {
    const res = await runToolArgs(ggufToolPath, a.args)
    if (!res.stdout) {
      console.log(`[GGUF] llama-gguf (${a.label}) produced no stdout | code=${res.code} stderr=${res.stderr.substring(0, 120)}`)
      continue
    }
    // Accept output if it contains metadata-like keys.
    const lower = res.stdout.toLowerCase()
    if (lower.includes('general.architecture') || lower.includes('general.name') ||
        lower.includes('llama.') || lower.includes('block_count') ||
        lower.includes('context_length') || lower.includes('chat_template')) {
      console.log(`[GGUF] llama-gguf (${a.label}) succeeded — ${res.stdout.length} bytes`)
      return res.stdout
    }
    console.log(`[GGUF] llama-gguf (${a.label}) output didn't look like metadata (${res.stdout.length} bytes)`)
  }
  return ''
}

// ---------------------------------------------------------------------------
// GGUF file_type enum → human-readable quant name, used for BPW math.
// Source: ggml.h GGML_FTYPE values. Used to label the dominant quantization
// and (via the BPW table) to estimate weight bits-per-weight when the exact
// per-tensor census isn't available.
// ---------------------------------------------------------------------------
const GGUF_FTYPE_NAMES: Record<number, string> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 4: 'Q4_1_SOME_F16',
  7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S',
  12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M',
  16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS',
  20: 'IQ2_XS', 21: 'Q2_K_S', 22: 'IQ3_XS', 23: 'IQ3_XXS',
  24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M',
  28: 'IQ2_S', 29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M',
  32: 'BF16', 33: 'Q4_0_4_4', 34: 'Q4_0_4_8', 35: 'Q4_0_8_8',
  36: 'TQ1_0', 37: 'TQ2_0', 38: 'IQ2_XXS_NL'
}
// Initial hypothesis was that Unsloth's Dynamic/
// UD-* quants have an internal general.file_type that disagrees with their
// own filename labeling, and that the filename was therefore the more useful
// thing to show. That was WRONG in the way that matters most: llama-server
// itself reads and reports the INTERNAL general.file_type when it loads the
// model — that's the actual ground truth for what's running, not the
// filename. Preferring the filename was actively counterproductive: it made
// our display disagree with llama-server's own logs, which is far more
// confusing than disagreeing with a marketing label on a download page.
// Reverted to prefer the internal metadata value; the filename-derived label
// (when different) is now shown as clearly-labeled supplementary info, not
// used to override the authoritative source.
const FILENAME_QUANT_PATTERN = /(?:^|[-_.])((?:IQ|TQ)[1-4]_[A-Z0-9]+|Q[2-8]_[A-Z0-9]+(?:_[A-Z0-9]+)?|Q[4-8]_[01]|BF16|F16|F32)(?:[-_.]|$)/i
export function parseQuantFromFilename(filePath: string): string | null {
  const base = filePath.split(/[\\/]/).pop() || filePath
  const m = base.match(FILENAME_QUANT_PATTERN)
  if (!m) return null
  // Normalize casing to match GGUF_FTYPE_NAMES convention (e.g. "q3_k_xl" -> "Q3_K_XL").
  return m[1].toUpperCase()
}

function ggufFileTypeName(ftype: number): string | null {
  return GGUF_FTYPE_NAMES[ftype] || null
}

// Parse the output of `llama-gguf` into a key-value map.
// The tool prints lines in one of these forms (depending on version):
//   key: value
//   key = value
//   * key: value        (bullet prefix)
//   - key = value       (dash prefix)
// Some versions also print the value wrapped in quotes; we strip them.
function parseGgufToolOutput(output: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const line of output.split('\n')) {
    // Strip leading bullet/dash markers and whitespace.
    const trimmed = line.trim().replace(/^[-*•·]+\s*/, '')
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('=')) continue
    // Try "key: value" or "key = value" (whichever separator appears first).
    const colonIdx = trimmed.indexOf(':')
    const eqIdx = trimmed.indexOf('=')
    let sep = -1
    if (colonIdx > 0 && (eqIdx < 0 || colonIdx < eqIdx)) sep = colonIdx
    else if (eqIdx > 0) sep = eqIdx
    if (sep > 0) {
      const key = trimmed.substring(0, sep).trim().toLowerCase()
      let val = trimmed.substring(sep + 1).trim()
      // Strip surrounding quotes from string values.
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      // Only keep printable, non-empty scalar values (skip array/struct dumps).
      if (key && val && !val.startsWith('[') && val.length < 100000) map[key] = val
    }
  }
  return map
}

// Scan a backend root for installed backend versions.
// A backend root can contain three layouts, checked in this order for each
// fork folder:
//   1. NEW MULTI-TYPE LAYOUT:  <backendKey>/<type>/<version>/...exe
//      (type is a GPU-runtime variant folder -- vulkan, cuda-12.4, rocm,
//      etc. -- see shared/backendType.ts; a release with several variants
//      of the same version needs this so they don't collide.) Identified by
//      a BACKEND_TYPE_MARKER sentinel file smartExtractBackend writes into
//      every type folder -- a plain recursive exe search can't reliably
//      tell "type/version/.../exe" apart from a legacy version folder whose
//      exe happens to be nested a level or two deep (both are just "an exe
//      somewhere a few directories down"), so the marker is authoritative
//      whenever present.
//   2. LEGACY PER-FORK LAYOUT: <backendKey>/<version>/...exe
//      (installs made before multi-type support existed keep working
//      exactly as before -- backendType is left undefined/null for these.
//      Only tried when the marker from layout 1 is absent.)
//   3. LEGACY FLAT LAYOUT:     <version>/...exe directly at the root
//      (assumes the default "llama.cpp" fork.)
// What the install marker (or, for a build, its source marker) says about a version folder.
function installStamp(versionDir: string): Pick<BackendVersion, 'tracked' | 'commit' | 'installDir'> {
  const marker = readInstallMarker(versionDir)
  const commit = marker?.commit ?? readSourceMarker(versionDir)?.commit ?? (existsSync(join(versionDir, '.git')) ? readHeadCommit(versionDir) : null)
  return { tracked: isAppInstall(versionDir), commit: commit ?? null, installDir: versionDir }
}

async function scanBackendRoot(rootDir: string, rootExternal: boolean, rootIndex: number): Promise<BackendVersion[]> {
  const out: BackendVersion[] = []
  // Each engine folder, wherever it is: the llama.cpp engines are in the llama.cpp folder, any other beside it.
  for (const fk of listForkDirs(rootDir)) {
    const e = { name: fk.key }
    // Strata's shared data folder lives beside the repo folders.
    if (e.name.toLowerCase() === STRATA_DATA_DIRNAME.toLowerCase()) continue
    const forkDir = fk.dir
    const folderCard = cardForFolder(e.name)
    if (folderCard) {
      // An engine that does not run on this system has nothing runnable here; the tracker still lists what is installed.
      if (!cardSupportsPlatform(folderCard.card, process.platform)) continue
      for (const v of scanCardEngine(folderCard.card, folderCard.name, forkDir, e.name, rootDir, rootIndex, rootExternal)) {
        // A clone is named by what it is on, like a git engine's version.
        if (existsSync(join(v.path, '.git'))) {
          // What another OS built in its own clone cannot run here.
          if (folderCard.card.source?.perOs) {
            const owner = cloneOsOf(v.path)
            if (owner && owner !== NATIVE_PLATFORM) continue
          }
          v.version = await gitEngineVersionLabel(v.path)
          v.displayName = `${folderCard.name} (${v.version})`
        }
        out.push({ ...v, ...installStamp(v.path) })
      }
      continue
    }
    let l2Entries: import('fs').Dirent[]
    try {
      l2Entries = await fsPromises.readdir(forkDir, { withFileTypes: true })
    } catch {
      l2Entries = []
    }
    // Dot folders hold staging copies, the source clone and build trees.
    const l2Dirs = l2Entries.filter(d => d.isDirectory() && !d.name.startsWith('.') && !fk.exclude.has(d.name.toLowerCase()))
    let foundAnyNested = false
    for (const l2 of l2Dirs) {
      const l2Path = join(forkDir, l2.name)
      // A git-installed engine (Strata): a clone recognised by its files.
      if (looksLikeStrataClone(l2Path)) {
        foundAnyNested = true
        // Another OS's instance in a shared engines folder is not ours to list or launch.
        const owner = cloneOsOf(l2Path)
        if (owner && owner !== NATIVE_PLATFORM) continue
        const version = await gitEngineVersionLabel(l2Path)
        out.push({
          id: `${rootIndex}::${e.name}::${l2.name}`,
          name: l2.name,
          displayName: `${e.name} (${version})`,
          backendKey: e.name,
          backendType: null,
          version,
          path: l2Path,
          ...installStamp(l2Path),
          exe: strataLauncherName(),
          hasCommands: existsSync(join(BACKEND_DIR, e.name, 'commands.json')),
          engine: 'strata',
          rootDir,
          external: rootExternal
        })
        continue
      }
      // The marker file is the ONLY reliable way to tell "l2 is a TYPE
      // folder containing version subfolders" apart from "l2 IS a version
      // folder whose exe happens to be nested a level or two deep" --
      // structurally, a recursive exe search can't distinguish
      // type/version/build/exe from version/build/bin/exe, since both are
      // just "an exe somewhere a few directories down". Trust the marker
      // when present; only fall back to guessing by structure for
      // installs made before the marker existed.
      const isMarkedTypeFolder = existsSync(join(l2Path, BACKEND_TYPE_MARKER))
      if (!isMarkedTypeFolder) {
        // Try layout 2 (l2 IS the version): exe directly inside (or nested
        // build/bin/).
        const directFound = discoverNativeExe(l2Path)
        if (directFound) {
          foundAnyNested = true
          out.push({
            id: `${rootIndex}::${e.name}::${l2.name}`,
            name: l2.name,
            displayName: `${e.name} (${l2.name})`,
            backendKey: e.name,
            backendType: null,
            version: l2.name,
            path: directFound.dir,
            ...installStamp(l2Path),
            exe: directFound.exeName,
            runtimeLibs: detectRuntimeLibs(directFound.dir),
            hasCommands: existsSync(join(BACKEND_DIR, e.name, 'commands.json')),
            rootDir,
            external: rootExternal
          })
          continue
        }
      }
      // Layout 1: l2 is a TYPE folder -- look one level deeper for version
      // subfolders that actually contain an exe.
      let l3Entries: import('fs').Dirent[]
      try {
        l3Entries = await fsPromises.readdir(l2Path, { withFileTypes: true })
      } catch {
        l3Entries = []
      }
      for (const l3 of l3Entries.filter(d => d.isDirectory() && !d.name.startsWith('.staging-'))) {
        const l3Path = join(l2Path, l3.name)
        const found = discoverNativeExe(l3Path)
        if (!found) continue
        foundAnyNested = true
        out.push({
          id: `${rootIndex}::${e.name}::${l2.name}::${l3.name}`,
          name: l3.name,
          displayName: `${e.name} [${l2.name}] (${l3.name})`,
          backendKey: e.name,
          backendType: l2.name,
          version: l3.name,
          path: found.dir,
          ...installStamp(l3Path),
          exe: found.exeName,
          runtimeLibs: detectRuntimeLibs(found.dir),
          hasCommands: existsSync(join(BACKEND_DIR, e.name, 'commands.json')),
          rootDir,
          external: rootExternal
        })
      }
    }
    if (foundAnyNested) continue
    // 3. LEGACY FLAT LAYOUT: forkDir itself contains the exe (no version subfolders).
    // The exe may be directly in forkDir or nested in build/bin/.
    const direct = discoverNativeExe(forkDir)
    if (direct) {
      // Legacy: the folder name is the version; assume the default "llama.cpp" fork.
      const version = e.name
      out.push({
        id: `${rootIndex}::llama.cpp::${version}`,
        name: version,
        displayName: `llama.cpp (${version})`,
        backendKey: 'llama.cpp',
        backendType: null,
        version,
        path: direct.dir,
        ...installStamp(forkDir),
        exe: direct.exeName,
        runtimeLibs: detectRuntimeLibs(direct.dir),
        hasCommands: existsSync(join(BACKEND_DIR, 'llama.cpp', 'commands.json')),
        rootDir,
        external: rootExternal
      })
    }
  }
  return out
}

// --------------------------------------------------------------------------
// Default commands schema + tracked-backend default overrides
// --------------------------------------------------------------------------
// The built-in parameter schema of an engine: the parameter list of its card, which is
// shipped with the app for llama.cpp and Strata (resources/engine-cards/) and is that of
// the engine card for any other engine.
function loadEngineCommandsSchema(engine: EngineId): CommandsSchema | null {
  const card = engineCardOf(engine) ?? nativeCardOf(engine)
  if (!card) return null
  return engineCommandsSchema(card)
}

// Produce a commands.json for a tracked backend, applying defaultOptions overrides.
function buildTrackedCommandsSchema(tracked: TrackedBackend): CommandsSchema | null {
  const base = loadEngineCommandsSchema(engineOf(tracked))
  if (!base) return null
  if (tracked.defaultOptions) {
    for (const cat of base.categories) {
      for (const cmd of cat.commands) {
        const opts = tracked.defaultOptions[cmd.arg]
        if (opts) cmd.options = opts
      }
    }
  }
  for (const extra of tracked.extraCommands || []) {
    const cat = base.categories.find(c => c.name === extra.name)
    // A parameter the schema already has, in any group, is not added again.
    const known = new Set(base.categories.flatMap(c => c.commands.flatMap(x => [x.arg, ...(x.aliases ?? [])])))
    const added = extra.commands.filter(c => !known.has(c.arg)).map(c => ({ ...c }))
    if (cat) cat.commands.push(...added)
    else base.categories.push({ name: extra.name, icon: extra.icon, commands: added })
  }
  return base
}

// Migration: '--mmap'/'--mlock' (independent booleans) → '--load-mode'
// (single select matching llama.cpp's real spec: 'auto' | 'none' | 'mmap' |
// 'mlock' | 'mmap+mlock' | 'dio').
//
// This is a genuine llama.cpp deprecation (its own log output says so
// directly: "--mlock is deprecated. use --load-mode mlock instead" /
// "--mmap and --no-mmap are deprecated. use --load-mode mmap instead"), but
// it's also fixing a real bug in how this app used to build the CLI args in
// the first place. Boolean flags here follow a "true → push the bare flag,
// false → push nothing" convention (see the args-building loop in
// ModelCard.tsx) — fine for flags whose OFF state IS "absent" (like
// --verbose), but wrong for --mmap, whose off state needs an EXPLICIT
// negating flag (--no-mmap) because llama.cpp's own internal default is
// mmap-on ('auto'). So turning the Memory Map switch off in this app never
// actually disabled mmap — it just stopped passing anything, and llama.cpp
// quietly kept using its own default. That's exactly bug report #3: "when
// turn both of them off, llama.cpp says mmap is enabled anyway".
//
// It also explains bug report #1: with mmap OFF (→ no flag emitted at all)
// and mlock ON (→ bare --mlock emitted), llama.cpp's deprecated-flag
// compatibility shim apparently expects --mmap to have been explicitly
// resolved (true OR false) before it can safely fold --mlock into the new
// load-mode machinery; left implicit, the shim's internal mmap base pointer
// never gets set up, and locking un-mapped memory hits
// `GGML_ASSERT(addr) failed` in llama-mmap.cpp. Note this ISN'T actually an
// invalid combination in the real spec — 'mlock' by itself (mmap off,
// mlock on) is one of the six listed modes — it's specifically the
// deprecated-flag compat SHIM that mishandles it. Migrating straight to
// '--load-mode mlock' sidesteps the shim (and the bug) entirely rather than
// working around it.
//
// Migration mapping (applied once per template, honoring what each switch
// combination actually meant as UI intent — not the old broken runtime
// result, since fixing that misbehavior is the point of this migration):
//   --mlock: true,  --mmap: true         → 'mmap+mlock'
//   --mlock: true,  --mmap: false/unset  → 'mlock'   (now a real, valid mode
//                                                       on its own — see above)
//   --mlock: not true, --mmap: true      → 'mmap'
//   --mlock: not true, --mmap: false     → 'none'    (explicit "both off")
//   neither key ever set                 → leave '--load-mode' unset, so the
//                                           schema's own default ('auto')
//                                           applies — don't force an explicit
//                                           value onto a template that never
//                                           touched this setting.
function migrateLoadModeArgs(args: Record<string, unknown>): { args: Record<string, unknown>; changed: boolean } {
  if (args['--mmap'] === undefined && args['--mlock'] === undefined) return { args, changed: false }
  const next = { ...args }
  if (next['--mlock'] === true && next['--mmap'] === true) next['--load-mode'] = 'mmap+mlock'
  else if (next['--mlock'] === true) next['--load-mode'] = 'mlock'
  else if (next['--mmap'] === true) next['--load-mode'] = 'mmap'
  else if (next['--mmap'] === false) next['--load-mode'] = 'none'
  delete next['--mmap']
  delete next['--mlock']
  return { args: next, changed: true }
}

// --ctx-size-dft (LLAMA_ARG_CTX_SIZE_DRAFT) never existed in llama.cpp; it
// was invented and only ever reachable through the N-gram Modifier UI, which
// llama-server rejects as an unknown argument. Strip it from any template
// that already has it stored.
function migrateCtxSizeDftArgs(args: Record<string, unknown>): { args: Record<string, unknown>; changed: boolean } {
  if (args['--ctx-size-dft'] === undefined) return { args, changed: false }
  const next = { ...args }
  delete next['--ctx-size-dft']
  return { args: next, changed: true }
}

// --------------------------------------------------------------------------
// Model downloads: queued, retried, and resumable across app restarts.
// Mirrors the reliability model of the author's CFD CLI tool (github.com/
// RenZekta/CFD) -- a bounded automatic retry budget per item, then a real
// error the user has to act on, plus enough left on disk to pick back up
// from after an interruption -- adapted for a long-lived GUI process rather
// than CFD's disposable per-folder worker window.
//
// This intentionally does NOT reuse CFD's own retry shape (1 initial
// attempt + 3 retries, repeated over up to 3 "big cycles" = 10 attempts
// total, requeued at the tail between cycles). That shape exists because
// each CFD worker invocation is stateless and cycles the whole queue; a
// single always-running Map entry with its own backoff timer is the
// simpler, equally reliable equivalent here, so it just retries a fixed
// small number of times with growing delays before surfacing an error.
//
// Like CFD, only attempts that get nowhere spend the budget. The partial
// file is measured after every attempt; one that left it larger than the
// previous attempt did is a resumable download still moving forward, so the
// count starts over and a connection that keeps dropping but keeps gaining
// ground is never given up on.
// --------------------------------------------------------------------------
interface ModelDownloadTask {
  id: string                  // repoId+filename (or bare filename for a pasted direct URL) -- never just the filename alone, so two repos shipping a same-named file can't collide (see enqueueModelDownload)
  url: string
  filename: string
  repoId?: string
  destPath: string            // final path -- pause/cancel never touch this, only ever the .tmp (see cancelModelDownloadImpl)
  receivedBytes: number
  totalBytes: number
  speed: number
  phase: 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'cancelled'
  error?: string
  attempt: number             // automatic retries used without gaining ground; reset on a manual Resume and whenever an attempt grows the partial file
  progressMark: number        // size of the partial file when the previous attempt ended (or the run began); an attempt only counts as progress by growing it
  cancelFn?: () => void
  retryTimer?: NodeJS.Timeout
}
const modelDownloadTasks = new Map<string, ModelDownloadTask>()
const modelDownloadQueue: string[] = []
// CFD runs one download per folder but folders in parallel; this app
// downloads everything into one shared model library, so the closest
// equivalent is one shared cap across all of them rather than per-folder.
const MAX_CONCURRENT_MODEL_DOWNLOADS = 3
let activeModelDownloadCount = 0
const MODEL_DL_MAX_RETRIES = 3
const MODEL_DL_RETRY_DELAYS_MS = [5000, 15000, 30000]
const broadcastTimes = new Map<string, number>()
const BROADCAST_THROTTLE_MS = 200
function canBroadcast(id: string): boolean {
  const now = Date.now()
  const last = broadcastTimes.get(id) || 0
  if (now - last >= BROADCAST_THROTTLE_MS) { broadcastTimes.set(id, now); return true }
  return false
}

// The crash-recovery journal (this app's equivalent of CFD's .cfd.queue /
// .cfd.current files): every not-yet-finished task's identity, rewritten
// after every state change. Deliberately does NOT persist receivedBytes --
// the .tmp file's actual on-disk size is always used to recover from,
// since the journal write and the last bytes hitting disk are not atomic
// with each other and the file is the one source of truth that can't lie.
const MODEL_DOWNLOADS_JOURNAL = join(APP_ROOT, 'model-downloads.json')
function partialFileSize(path: string): number {
  try { return statSync(path).size } catch { return 0 }
}
function saveDownloadJournal(): void {
  try {
    const entries = Array.from(modelDownloadTasks.values())
      .filter(t => t.phase !== 'done' && t.phase !== 'cancelled')
      .map(t => ({ id: t.id, url: t.url, filename: t.filename, repoId: t.repoId, destPath: t.destPath }))
    writeFileSync(MODEL_DOWNLOADS_JOURNAL, JSON.stringify(entries))
  } catch { /* best-effort -- worst case a future crash can't recover this one */ }
}
// Called once at startup (see registerIpcHandlers). Anything the journal
// remembers whose .tmp is actually still on disk is surfaced as 'paused'
// -- ready for the user to Resume or Cancel -- rather than left invisible
// on disk the way an interrupted download used to be. An entry whose .tmp
// is already gone (finished by hand outside the app, or genuinely never
// got started) is silently dropped instead.
function reconcileModelDownloadJournal(): void {
  let entries: Array<{ id: string; url: string; filename: string; repoId?: string; destPath: string }> = []
  try { entries = JSON.parse(readFileSync(MODEL_DOWNLOADS_JOURNAL, 'utf-8')) } catch { return }
  for (const e of entries) {
    if (modelDownloadTasks.has(e.id)) continue
    let size = 0
    try { size = statSync(e.destPath + '.tmp').size } catch { continue }
    modelDownloadTasks.set(e.id, {
      id: e.id, url: e.url, filename: e.filename, repoId: e.repoId, destPath: e.destPath,
      receivedBytes: size, totalBytes: 0, speed: 0, phase: 'paused', attempt: 0, progressMark: size
    })
  }
  saveDownloadJournal()
}

function broadcastModelDownload(task: ModelDownloadTask, force = false): void {
  if (!force && !canBroadcast(task.id)) return
  const payload = {
    id: task.id, filename: task.filename, repoId: task.repoId, destPath: task.destPath,
    receivedBytes: task.receivedBytes, totalBytes: task.totalBytes, speed: task.speed,
    phase: task.phase, error: task.error,
    percent: task.totalBytes > 0 ? Math.round(task.receivedBytes / task.totalBytes * 100) : 0,
    queuePosition: task.phase === 'queued' ? modelDownloadQueue.indexOf(task.id) + 1 : undefined
  }
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) win.webContents.send('model-download-progress', payload)
  })
}
// Frees this task's concurrency slot and lets the next queued item start.
// Only ever called when a task LEAVES the "occupying a slot" state for
// good this run (done, exhausted its retries, paused, or cancelled) --
// NOT between automatic retries, which deliberately keep holding their
// slot rather than let others start while this one is just backing off.
function releaseModelDownloadSlot(): void {
  activeModelDownloadCount = Math.max(0, activeModelDownloadCount - 1)
  pumpModelDownloadQueue()
}
function pumpModelDownloadQueue(): void {
  while (activeModelDownloadCount < MAX_CONCURRENT_MODEL_DOWNLOADS && modelDownloadQueue.length > 0) {
    const id = modelDownloadQueue.shift()!
    const task = modelDownloadTasks.get(id)
    if (!task || task.phase !== 'queued') continue
    activeModelDownloadCount++
    beginModelDownloadAttempt(task, task.receivedBytes)
  }
  // Keep everyone still waiting told of their new position.
  modelDownloadQueue.forEach(qid => {
    const t = modelDownloadTasks.get(qid)
    if (t) broadcastModelDownload(t, true)
  })
}
function beginModelDownloadAttempt(task: ModelDownloadTask, startByte: number): void {
  task.phase = 'downloading'
  task.error = undefined
  broadcastModelDownload(task, true)
  const tmpPath = task.destPath + '.tmp'
  task.cancelFn = startDownload(
    task.url, tmpPath, startByte,
    (received, total, speed) => { task.receivedBytes = received; task.totalBytes = total; task.speed = speed; broadcastModelDownload(task) },
    () => {
      task.cancelFn = undefined
      try {
        renameSync(tmpPath, task.destPath)
      } catch (err) {
        task.phase = 'error'; task.speed = 0
        task.error = `Downloaded, but couldn't move the file into place: ${err instanceof Error ? err.message : String(err)}`
        releaseModelDownloadSlot(); broadcastModelDownload(task, true); saveDownloadJournal()
        return
      }
      task.phase = 'done'; task.speed = 0; task.attempt = 0
      releaseModelDownloadSlot()
      broadcastModelDownload(task, true)
      saveDownloadJournal()
      setTimeout(() => { modelDownloadTasks.delete(task.id); broadcastTimes.delete(task.id) }, 5000)
    },
    (err) => {
      task.cancelFn = undefined
      // A deliberate Pause/Cancel destroys the in-flight request itself,
      // which surfaces here as a stream error -- must not be treated as a
      // real failure to retry, since pauseModelDownloadImpl/
      // cancelModelDownloadImpl already set the task's real terminal phase
      // and released its slot before calling it.
      if (task.phase !== 'downloading') return
      // startDownload flushes what it received before reporting, so the file
      // on disk is the true resume point and the true measure of progress.
      const onDisk = partialFileSize(tmpPath)
      if (onDisk > task.progressMark) task.attempt = 0
      task.progressMark = onDisk
      task.attempt += 1
      if (task.attempt <= MODEL_DL_MAX_RETRIES) {
        const delay = MODEL_DL_RETRY_DELAYS_MS[task.attempt - 1] ?? MODEL_DL_RETRY_DELAYS_MS[MODEL_DL_RETRY_DELAYS_MS.length - 1]
        task.error = `${err.message} — retrying (${task.attempt}/${MODEL_DL_MAX_RETRIES})`
        task.speed = 0
        broadcastModelDownload(task, true)
        // A server that ignored the Range header needs a from-scratch
        // restart, not another resume attempt at the same offset -- that
        // would just hit the exact same rejection again.
        const resumeFrom = err instanceof RangeNotSupportedError ? 0 : onDisk
        task.receivedBytes = resumeFrom
        task.retryTimer = setTimeout(() => {
          task.retryTimer = undefined
          if (task.phase === 'downloading') beginModelDownloadAttempt(task, resumeFrom)
        }, delay)
      } else {
        task.phase = 'error'; task.error = err.message; task.speed = 0
        releaseModelDownloadSlot()
        broadcastModelDownload(task, true)
        saveDownloadJournal()
        console.error('Model download error:', err)
      }
    }
  )
  saveDownloadJournal()
}
async function enqueueModelDownload(opts: {
  url: string; filename: string; repoId?: string; modelFolder?: string
}): Promise<{ success: boolean; id?: string; error?: string }> {
  const id = `${opts.repoId || ''}::${opts.filename}`
  const existing = modelDownloadTasks.get(id)
  if (existing && existing.phase !== 'done' && existing.phase !== 'error' && existing.phase !== 'cancelled') {
    return { success: false, error: 'Already downloading' }
  }
  const sub = (opts.modelFolder || opts.repoId?.split('/').pop() || 'downloads').trim() || 'downloads'
  const mainFolder = await resolveMainModelFolder()
  const targetDir = join(mainFolder, sub)
  if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true })
  // A file from a repo subfolder lands directly in the model folder: the
  // Models tab reads one folder level, and the shards of a split model have
  // to sit together for llama.cpp to find them.
  const fileName = basename(opts.filename)
  const finalPath = join(targetDir, fileName)
  for (const other of modelDownloadTasks.values()) {
    if (other.id !== id && other.destPath === finalPath && other.phase !== 'done' && other.phase !== 'error' && other.phase !== 'cancelled') {
      return { success: false, error: `Another download is already writing ${fileName}` }
    }
  }
  const task: ModelDownloadTask = {
    id, url: opts.url, filename: fileName, repoId: opts.repoId,
    destPath: finalPath, receivedBytes: 0, totalBytes: 0, speed: 0,
    phase: 'queued', attempt: 0, progressMark: 0
  }
  modelDownloadTasks.set(id, task)
  modelDownloadQueue.push(id)
  broadcastModelDownload(task, true)
  pumpModelDownloadQueue()
  return { success: true, id }
}
function pauseModelDownloadImpl(id: string): { success: boolean; error?: string } {
  const task = modelDownloadTasks.get(id)
  if (!task) return { success: false, error: 'Not found' }
  if (task.phase === 'queued') {
    const qi = modelDownloadQueue.indexOf(id)
    if (qi !== -1) modelDownloadQueue.splice(qi, 1)
    task.phase = 'paused'
    broadcastModelDownload(task, true)
    saveDownloadJournal()
    return { success: true }
  }
  if (task.phase !== 'downloading') return { success: false, error: 'Not downloading' }
  if (task.retryTimer) { clearTimeout(task.retryTimer); task.retryTimer = undefined }
  task.phase = 'paused'
  task.speed = 0
  broadcastTimes.delete(id)
  task.cancelFn?.()
  releaseModelDownloadSlot()
  broadcastModelDownload(task, true)
  saveDownloadJournal()
  return { success: true }
}
function resumeModelDownloadImpl(id: string): { success: boolean; error?: string } {
  const task = modelDownloadTasks.get(id)
  if (!task || task.phase !== 'paused') return { success: false, error: 'Not paused' }
  task.receivedBytes = partialFileSize(task.destPath + '.tmp')
  task.progressMark = task.receivedBytes
  task.attempt = 0
  task.error = undefined
  task.phase = 'queued'
  modelDownloadQueue.push(id)
  broadcastModelDownload(task, true)
  pumpModelDownloadQueue()
  return { success: true }
}
function cancelModelDownloadImpl(id: string): { success: boolean; error?: string } {
  const task = modelDownloadTasks.get(id)
  if (!task) return { success: false, error: 'Not found' }
  if (task.retryTimer) { clearTimeout(task.retryTimer); task.retryTimer = undefined }
  const wasActive = task.phase === 'downloading'
  if (task.phase === 'queued') {
    const qi = modelDownloadQueue.indexOf(id)
    if (qi !== -1) modelDownloadQueue.splice(qi, 1)
  }
  task.phase = 'cancelled'
  task.cancelFn?.()
  // Only the .tmp is ever this function's to delete -- the final path is
  // never written to by an in-flight download (only the atomic rename on
  // success touches it), so a same-named file that already existed before
  // this download started (e.g. cancelling a re-download of a model
  // already on disk) is never at risk from a Cancel.
  try { unlinkSync(task.destPath + '.tmp') } catch {}
  broadcastModelDownload(task, true)
  if (wasActive) releaseModelDownloadSlot()
  modelDownloadTasks.delete(id)
  saveDownloadJournal()
  return { success: true }
}
function listModelDownloadsImpl() {
  return Array.from(modelDownloadTasks.values()).map(t => ({
    id: t.id, url: t.url, filename: t.filename, repoId: t.repoId, destPath: t.destPath,
    receivedBytes: t.receivedBytes, totalBytes: t.totalBytes, speed: t.speed, phase: t.phase, error: t.error,
    percent: t.totalBytes > 0 ? Math.round(t.receivedBytes / t.totalBytes * 100) : 0,
    queuePosition: t.phase === 'queued' ? modelDownloadQueue.indexOf(t.id) + 1 : undefined
  }))
}

// Non-2xx responses are rejected with the server's own message: GitHub's API
// answers rate limiting (403/429, common behind shared egress IPs such as VPN
// or WARP exits) with a JSON object rather than the expected array, which
// would otherwise surface as a misleading "invalid response".
interface JsonResponse { body: unknown; headers: http.IncomingHttpHeaders }

async function fetchJson(url: string): Promise<unknown> {
  return (await fetchJsonResponse(url)).body
}

function fetchJsonResponse(url: string, redirectsLeft = 5): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'User-Agent': `xlm-studio/${app.getVersion()}`, Accept: 'application/json' }
    // Only ever sent to the GitHub API host itself, never to a redirect target.
    const token = new URL(url).hostname === 'api.github.com' ? getGithubToken() : null
    if (token) headers.Authorization = `Bearer ${token}`
    const get = url.startsWith('https') ? https.get : http.get
    const req = get(url, { headers }, (res) => {
      const status = res.statusCode || 0
      if ([301, 302, 307, 308].includes(status) && res.headers.location) {
        res.resume()
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'))
        fetchJsonResponse(new URL(res.headers.location, url).toString(), redirectsLeft - 1).then(resolve).catch(reject)
        return
      }
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => {
        let body: unknown
        try { body = JSON.parse(data) } catch { body = undefined }
        if (status < 200 || status >= 300) {
          const msg = (body as { message?: string } | undefined)?.message
          const remaining = res.headers['x-ratelimit-remaining']
          const rateLimited = status === 429 || (status === 403 && (remaining === '0' || /rate limit/i.test(msg || '')))
          if (status === 401 && token) {
            return reject(new Error('GitHub rejected the saved access token (HTTP 401). Replace or remove it in Settings.'))
          }
          return reject(new Error(rateLimited
            ? `GitHub API rate limit reached (HTTP ${status}). ${token
              ? 'Try again later.'
              : 'Anonymous requests are limited per IP address, which a VPN/WARP exit IP shares with other users. Add a GitHub access token in Settings to raise the limit.'}`
            : `HTTP ${status}${msg ? `: ${msg}` : ''}`))
        }
        if (body === undefined) return reject(new Error('Response was not valid JSON'))
        resolve({ body, headers: res.headers })
      })
    })
    req.on('error', reject)
    req.setTimeout(15000, () => req.destroy(new Error('Request timed out')))
  })
}

// --------------------------------------------------------------------------
// KV Cache Checkpoints -- naming, save/restore over the llama-server slot
// API, and the redundant-checkpoint scan.
// --------------------------------------------------------------------------

// Replace characters that are illegal (or awkward) in a filename on Windows
// or POSIX so an arbitrary model/Template name can never produce a path
// llama-server's --slot-save-path filename can't write to.
function sanitizeCheckpointNamePart(s: string): string {
  return s.replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100) || 'unnamed'
}

// A slot's KV state can be gigabytes, so save/restore get far longer than an
// ordinary API call before being abandoned.
const SLOT_IO_TIMEOUT_MS = 120_000

// POST a JSON body to a local llama-server instance and parse the JSON
// response. Slot save/restore are single request/response calls (no SSE),
// unlike the streaming chat completion used by the benchmark tool. llama-server
// reports failures as a 4xx/5xx with a JSON error body, so those reject rather
// than resolve. The slot endpoints sit behind --api-key, hence the optional key.
function postJsonLocal(port: number, path: string, body: unknown, opts: { timeoutMs?: number; apiKey?: string; method?: string } = {}): Promise<any> {
  return new Promise((resolvePromise, reject) => {
    const payload = JSON.stringify(body)
    const req = http.request({
      hostname: '127.0.0.1', port, path, method: opts.method ?? 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {})
      },
      timeout: opts.timeoutMs ?? 8000
    }, (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => {
        const status = res.statusCode ?? 0
        let parsed: any = null
        try { parsed = JSON.parse(data) } catch {}
        if (status >= 400) reject(new Error(parsed?.error?.message || `HTTP ${status}`))
        else if (parsed === null) reject(new Error('Invalid JSON response'))
        else resolvePromise(parsed)
      })
    })
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')) })
    req.write(payload)
    req.end()
  })
}

// Extract the --model path out of a launch-args array the same way
// runModelImpl already pulls --port/--ctx-size out of it (index-based, since
// these are plain CLI args, not a structured object at this point).
function extractArgValue(args: string[], flag: string, shortFlag?: string): string | null {
  const idx = args.indexOf(flag)
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1]
  if (shortFlag) {
    const sIdx = args.indexOf(shortFlag)
    if (sIdx !== -1 && sIdx + 1 < args.length) return args[sIdx + 1]
  }
  return null
}

function checkpointFileName(modelPath: string, mode: 'model' | 'model-template', templateName: string): string {
  const modelBase = sanitizeCheckpointNamePart(basename(modelPath, extname(modelPath)))
  if (mode === 'model') return `${modelBase}.bin`
  return `${modelBase}-${sanitizeCheckpointNamePart(templateName)}.bin`
}

// A Template's own 'disabled'/'enabled' pins checkpointing off or on for it
// regardless of the global switch; 'follow' (or unset) defers to the global
// switch entirely.
function resolveCheckpointEnabled(globalEnabled: boolean, checkpointMode: CheckpointMode | undefined): boolean {
  if (checkpointMode === 'disabled') return false
  if (checkpointMode === 'enabled') return true
  return globalEnabled
}

// The file an engine that checkpoints by itself writes, under the same naming mode as slot checkpoints. Its own
// extension keeps it apart from a llama.cpp checkpoint of a model with the same name.
async function cardCheckpointArgs(card: EngineCard, o: { modelPath: string; templateName: string; checkpointMode?: CheckpointMode; args: Record<string, unknown> }): Promise<Record<string, unknown>> {
  if (!card.checkpoints?.automatic || !o.modelPath) return {}
  const cfg = (await loadSettings()).kvCacheCheckpoints || DEFAULT_KV_CACHE_CHECKPOINTS
  if (!resolveCheckpointEnabled(!!cfg.enabled, o.checkpointMode)) return {}
  return automaticCheckpointArgs(card, o.args, {
    checkpointDir: await resolveCheckpointFolder(),
    checkpointName: checkpointFileName(o.modelPath, cfg.mode, o.templateName).replace(/\.bin$/, '')
  })
}

// What the app supplies on top of the Template: checkpoint places, and a vision tower kept in RAM.
async function cardAutoArgs(card: EngineCard, o: { modelPath: string; templateName: string; checkpointMode?: CheckpointMode; args: Record<string, unknown> }, skipCheckpoint?: boolean): Promise<Record<string, unknown>> {
  const out = skipCheckpoint ? {} : await cardCheckpointArgs(card, o)
  // Radiance keeps the tower in VRAM unless told otherwise, and refuses the setting for a model without one.
  if (card.memory?.estimator === 'radiance' && o.modelPath && isUnsetValue(o.args['--vision-tower-placement']) && o.args['--mm-max-patches'] !== 0) {
    try {
      if ((await readRadianceModel(o.modelPath)).tower > 0) out['--vision-tower-placement'] = 'ram'
    } catch {
      // An unreadable weight table leaves Radiance's own default.
    }
  }
  return out
}

// Writing a large cache at exit outlasts the usual grace.
const CHECKPOINT_STOP_GRACE_MS = 120_000
const CHECKPOINT_DIRECTORY_STOP_GRACE_MS = 300_000

// llama.cpp's slot endpoints, which a card replaces with its own.
const LLAMA_CHECKPOINTS: Required<Pick<CardCheckpoints, 'save' | 'restore'>> = {
  save: { method: 'POST', path: '/slots/0?action=save', body: { filename: '{filename}' } },
  restore: { method: 'POST', path: '/slots/0?action=restore', body: { filename: '{filename}' } }
}

function checkpointRequest(spec: CardHttpSpec, vars: { filename: string; checkpointDir: string }): { method: string; path: string; body: Record<string, unknown> } {
  const fill = (t: string) => t.replace(/\{(filename|checkpointDir)\}/g, (_m, k: 'filename' | 'checkpointDir') => vars[k])
  const body: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(spec.body ?? {})) body[k] = typeof v === 'string' ? fill(v) : v
  return { method: spec.method ?? 'POST', path: fill(spec.path), body }
}

// Save the currently running slot's KV cache to disk and record its token
// count in the index. Never throws -- a failed save (backend without
// --slot-save-path support, disk full, server already gone) is logged and
// otherwise ignored, since it must never block Stop.
async function saveSlotCheckpoint(opts: {
  port: number; modelPath: string; templateId: string; templateName: string; enabled: boolean; apiKey?: string; spec?: CardCheckpoints; dir?: string
}): Promise<void> {
  try {
    if (!opts.enabled || !opts.modelPath) return
    const settings = await loadSettings()
    const cfg = settings.kvCacheCheckpoints || DEFAULT_KV_CACHE_CHECKPOINTS
    const dir = opts.dir ?? await resolveCheckpointFolder()
    const filename = checkpointFileName(opts.modelPath, cfg.mode, opts.templateName)
    const filePath = join(dir, filename)
    const saveSpec = opts.spec?.save
    if (opts.spec && !saveSpec) return
    const req = checkpointRequest(saveSpec ?? LLAMA_CHECKPOINTS.save, { filename, checkpointDir: dir })
    const res = await postJsonLocal(opts.port, req.path, req.body, { timeoutMs: SLOT_IO_TIMEOUT_MS, apiKey: opts.apiKey, method: req.method })
    // llama.cpp's save response has reported the saved token count under a
    // couple of different key names across versions -- try each rather than
    // pinning to one.
    const tokens = typeof res?.n_saved === 'number' ? res.n_saved
      : typeof res?.tokens_saved === 'number' ? res.tokens_saved
      : typeof res?.n_tokens === 'number' ? res.n_tokens
      : null
    checkpointIndex[filePath] = {
      tokens, modelPath: opts.modelPath, templateId: opts.templateId,
      templateName: opts.templateName, mode: cfg.mode, savedAt: Date.now()
    }
    saveCheckpointIndex()
    const saveMs = typeof res?.timings?.save_ms === 'number' ? res.timings.save_ms : null
    emitAppLog(opts.templateId, opts.templateName, `💾 KV cache checkpoint saved — ${tokens != null ? `${tokens} tokens` : filename}${saveMs != null ? ` (${saveMs.toFixed(1)}ms)` : ''}`)
  } catch (err) {
    console.error('[kv-checkpoints] save failed:', err)
    emitAppLog(opts.templateId, opts.templateName, `⚠ KV cache checkpoint save failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// Lists a file the engine wrote itself, so the redundant-checkpoint cleanup covers it.
async function recordEngineCheckpoint(filePath: string, of: { modelPath: string; templateId: string; templateName: string }): Promise<void> {
  if (!existsSync(filePath) || join(await resolveCheckpointFolder(), basename(filePath)) !== join(filePath)) return
  const mode = (await loadSettings()).kvCacheCheckpoints?.mode || 'model'
  checkpointIndex[filePath] = { tokens: null, ...of, mode, savedAt: Date.now() }
  saveCheckpointIndex()
}

// Look up this Template's checkpoint under the CURRENT mode; if that's
// missing, fall back to the other mode's file for the same model (renaming
// it into the current mode's slot on disk and in the index so it isn't
// looked up as a stray leftover next time -- see the plan's rules 1/3).
function findCheckpointForTemplate(dir: string, modelPath: string, mode: 'model' | 'model-template', templateName: string): string | null {
  const primary = join(dir, checkpointFileName(modelPath, mode, templateName))
  if (existsSync(primary)) return primary
  const otherMode = mode === 'model' ? 'model-template' : 'model'
  const fallback = join(dir, checkpointFileName(modelPath, otherMode, templateName))
  if (!existsSync(fallback)) return null
  try {
    renameSync(fallback, primary)
    const entry = checkpointIndex[fallback]
    delete checkpointIndex[fallback]
    checkpointIndex[primary] = entry
      ? { ...entry, mode }
      : { tokens: null, modelPath, templateId: '', templateName, mode, savedAt: Date.now() }
    saveCheckpointIndex()
  } catch (err) {
    console.error('[kv-checkpoints] fallback rename failed:', err)
    return fallback
  }
  return primary
}

// Restore a saved slot into the freshly-started server, after checking the
// saved token count against this launch's actual context size (the
// over-context guard -- restoring a state larger than the context would
// corrupt llama-server's buffer). ctxSize of 0 means native/unbounded, so
// the guard never applies. Never throws.
async function restoreSlotCheckpoint(opts: {
  port: number; modelPath: string; templateId: string; templateName: string; ctxSize: number; enabled: boolean; apiKey?: string; spec?: CardCheckpoints; dir?: string
}): Promise<void> {
  try {
    if (!opts.enabled || !opts.modelPath) return
    const settings = await loadSettings()
    const cfg = settings.kvCacheCheckpoints || DEFAULT_KV_CACHE_CHECKPOINTS
    const dir = opts.dir ?? await resolveCheckpointFolder()
    const filePath = findCheckpointForTemplate(dir, opts.modelPath, cfg.mode, opts.templateName)
    if (!filePath) return
    const entry = checkpointIndex[filePath]
    if (entry?.tokens != null && opts.ctxSize > 0 && entry.tokens > opts.ctxSize) {
      try { unlinkSync(filePath) } catch {}
      delete checkpointIndex[filePath]
      saveCheckpointIndex()
      return
    }
    const restoreSpec = opts.spec?.restore
    if (opts.spec && !restoreSpec) return
    const req = checkpointRequest(restoreSpec ?? LLAMA_CHECKPOINTS.restore, { filename: basename(filePath), checkpointDir: dir })
    const res = await postJsonLocal(opts.port, req.path, req.body, { timeoutMs: SLOT_IO_TIMEOUT_MS, apiKey: opts.apiKey, method: req.method })
    // Same key-name tolerance as the save path -- llama.cpp has used
    // different field names for the restored token count across versions.
    const tokens = typeof res?.n_restored === 'number' ? res.n_restored
      : typeof res?.tokens_restored === 'number' ? res.tokens_restored
      : typeof res?.n_tokens === 'number' ? res.n_tokens
      : null
    const restoreMs = typeof res?.timings?.restore_ms === 'number' ? res.timings.restore_ms : null
    emitAppLog(opts.templateId, opts.templateName, `⏪ KV cache checkpoint restored — ${tokens != null ? `${tokens} tokens` : basename(filePath)}${restoreMs != null ? ` (${restoreMs.toFixed(1)}ms)` : ''}`)
  } catch (err) {
    console.error('[kv-checkpoints] restore failed:', err)
    emitAppLog(opts.templateId, opts.templateName, `⚠ KV cache checkpoint restore failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// GET /health answers 200 once the model is loaded and the slots exist (503
// while loading) and is exempt from --api-key. Log lines announcing readiness
// vary by llama.cpp build and by stream, so this is the readiness signal the
// restore waits on.
function probeHealth(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: '/health', timeout: 2000 }, (res) => {
      res.resume()
      resolvePromise(res.statusCode === 200)
    })
    req.on('error', () => resolvePromise(false))
    req.on('timeout', () => req.destroy())
  })
}

// Wait for this Template's server to report healthy, then restore. Runs
// detached from runModelImpl's return so a checkpoint restore never delays
// the Start response itself. Stops polling if the process it was started for
// exits or is replaced by a newer one for the same Template id, and is capped
// so a server that never becomes ready (crashes, hangs on load) isn't polled
// forever.
function restoreCheckpointWhenReady(opts: {
  templateId: string; port: number; modelPath: string; templateName: string; ctxSize: number; enabled: boolean; apiKey?: string; spec?: CardCheckpoints; timeoutMs?: number; dir?: string
}): Promise<void> {
  const startedAt = Date.now()
  const timeoutMs = opts.timeoutMs ?? 10 * 60 * 1000
  const proc = runningProcesses.get(opts.templateId)?.proc
  const stillCurrent = () => !!proc && runningProcesses.get(opts.templateId)?.proc === proc
  return (async () => {
    while (stillCurrent() && Date.now() - startedAt <= timeoutMs) {
      // A card engine is ready when the launch's own readiness check says so.
      if (opts.spec ? serverReadyFlags.get(opts.templateId) === true : await probeHealth(opts.port)) {
        if (stillCurrent()) await restoreSlotCheckpoint(opts)
        return
      }
      await new Promise(r => setTimeout(r, 500))
    }
  })()
}

// Delete every index entry (any mode) whose model file is no longer on
// disk, plus the .bin file itself. Unconditional -- there is never a reason
// to keep a checkpoint for a model that doesn't exist, so this runs on
// every model list refresh and on model deletion, not gated behind the
// redundant-checkpoints confirm/auto-delete setting.
function pruneCheckpointsForMissingModels(detectedModelPaths: Set<string>): void {
  let changed = false
  for (const [filePath, entry] of Object.entries(checkpointIndex)) {
    if (detectedModelPaths.has(entry.modelPath)) continue
    try { if (existsSync(filePath)) unlinkSync(filePath) } catch {}
    delete checkpointIndex[filePath]
    changed = true
  }
  if (changed) saveCheckpointIndex()
}

// Compute the set of checkpoints that are redundant under the CURRENT mode
// and the CURRENT set of Templates -- this single scan covers every case
// from the original plan: a leftover of the other naming mode once its
// replacement exists, a Template that was deleted, and a Template whose
// model was swapped out from under it (its old model-template checkpoint no
// longer matches what the Template would actually restore). Pure/read-only;
// deletion happens separately once the user (or the auto-delete setting)
// confirms.
function computeRedundantCheckpoints(mode: 'model' | 'model-template', templates: Record<string, any>[]): { file: string; entry: CheckpointIndexEntry; reason: string }[] {
  const templatesById = new Map(templates.map(t => [t.id, t]))
  const modelPathsWithModelEntry = new Set(
    Object.values(checkpointIndex).filter(e => e.mode === 'model').map(e => e.modelPath)
  )
  const modelTemplateCoverage = new Map<string, Set<string>>()
  for (const e of Object.values(checkpointIndex)) {
    if (e.mode !== 'model-template') continue
    if (!modelTemplateCoverage.has(e.modelPath)) modelTemplateCoverage.set(e.modelPath, new Set())
    modelTemplateCoverage.get(e.modelPath)!.add(e.templateId)
  }
  const templatesByModelPath = new Map<string, Set<string>>()
  for (const t of templates) {
    if (!t.modelPath) continue
    if (!templatesByModelPath.has(t.modelPath)) templatesByModelPath.set(t.modelPath, new Set())
    templatesByModelPath.get(t.modelPath)!.add(t.id)
  }

  const redundant: { file: string; entry: CheckpointIndexEntry; reason: string }[] = []
  for (const [file, entry] of Object.entries(checkpointIndex)) {
    if (entry.mode === 'model-template') {
      const template = templatesById.get(entry.templateId)
      if (entry.templateId && !template) {
        redundant.push({ file, entry, reason: 'Template no longer exists' })
        continue
      }
      if (template && template.modelPath && template.modelPath !== entry.modelPath) {
        redundant.push({ file, entry, reason: "Template's model has changed" })
        continue
      }
      if (mode === 'model' && modelPathsWithModelEntry.has(entry.modelPath)) {
        redundant.push({ file, entry, reason: 'Superseded by a per-model checkpoint' })
        continue
      }
    } else {
      if (mode === 'model-template') {
        const templatesForModel = templatesByModelPath.get(entry.modelPath)
        const covered = modelTemplateCoverage.get(entry.modelPath)
        const allCovered = !!templatesForModel && templatesForModel.size > 0 &&
          [...templatesForModel].every(id => covered?.has(id))
        if (allCovered) {
          redundant.push({ file, entry, reason: 'Superseded by per-Template checkpoints' })
        }
      }
    }
  }
  return redundant
}

// Thrown by startDownload when a Range request (startByte > 0) gets back a
// 200 instead of a 206 -- see the comment at that check. Callers that want
// to fall back to a from-scratch download on this specific failure (rather
// than just retrying the same broken resume) can check for this type.
class RangeNotSupportedError extends Error {
  constructor() { super('Server did not honor Range request (got 200, expected 206)') }
}
function startDownload(
  url: string,
  destPath: string,
  startByte: number,
  onProgress: (received: number, total: number, speed: number) => void,
  onDone: () => void,
  onError: (err: Error) => void
): () => void {
  let destroyed = false
  let currentReq: ReturnType<typeof https.get> | null = null
  const flags = startByte > 0 ? 'a' : 'w'
  const file = createWriteStream(destPath, { flags })
  let speedBytes = 0
  let lastSpeedCheck = Date.now()
  let currentSpeed = 0
  let failed = false
  // Everything received so far has to reach the disk before the caller
  // measures the partial file to resume from, so a failure is reported only
  // once the stream has been closed.
  const fail = (err: Error) => {
    if (destroyed || failed) return
    failed = true
    currentReq?.destroy()
    file.end(() => { if (!destroyed) onError(err) })
  }
  file.on('error', fail)
  const attempt = (currentUrl: string) => {
    const get = currentUrl.startsWith('https') ? https.get : http.get
    const headers: Record<string, string> = { 'User-Agent': 'xlm-studio/2.0' }
    if (startByte > 0) headers['Range'] = `bytes=${startByte}-`
    currentReq = get(currentUrl, { headers }, (res) => {
      if (destroyed) { res.destroy(); return }
      if (res.statusCode === 301 || res.statusCode === 302) {
        return attempt(res.headers.location!)
      }
      // A Range request that gets back 200 instead of 206 means the server
      // ignored the Range header and is sending the file from byte 0 --
      // appending that onto the partial file already on disk would
      // interleave two copies into one corrupt blob. Must fail loudly
      // instead: the caller can restart from 0, but silently "succeeding"
      // here is strictly worse than an explicit, retryable error.
      if (startByte > 0 && res.statusCode === 200) {
        res.destroy()
        fail(new RangeNotSupportedError())
        return
      }
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        fail(new Error(`HTTP ${res.statusCode}`))
        return
      }
      const contentLength = parseInt(res.headers['content-length'] || '0', 10)
      const totalBytes = contentLength + startByte
      let receivedBytes = startByte
      res.on('data', (chunk: Buffer) => {
        if (destroyed || failed) return
        // Without backpressure a fast connection buffers the whole archive in
        // memory faster than the disk drains it, and the resulting GC churn
        // stalls the main process.
        if (!file.write(chunk)) {
          res.pause()
          file.once('drain', () => res.resume())
        }
        receivedBytes += chunk.length
        speedBytes += chunk.length
        const now = Date.now()
        const elapsed = (now - lastSpeedCheck) / 1000
        if (elapsed >= 0.5) {
          currentSpeed = speedBytes / elapsed
          speedBytes = 0
          lastSpeedCheck = now
        }
        onProgress(receivedBytes, totalBytes, currentSpeed)
      })
      res.on('end', () => {
        if (destroyed) return
        file.end(() => {
          if (destroyed) return
          // Belt-and-suspenders: a Content-Length-declared response that
          // ends with fewer bytes than promised should already surface as a
          // stream error from Node's http parser rather than a clean 'end',
          // but verifying here means a corrupt/truncated file is never
          // silently accepted as done just because a future Node version
          // (or an unusual proxy in between) is looser about it.
          if (totalBytes > 0 && receivedBytes !== totalBytes) {
            fail(new Error(`Incomplete download: got ${receivedBytes} of ${totalBytes} bytes`))
            return
          }
          onDone()
        })
      })
      res.on('error', fail)
    }).on('error', fail)
  }
  attempt(url)
  return () => {
    if (destroyed) return
    destroyed = true
    currentReq?.destroy()
    file.end()
  }
}

// Smart backend extraction: ensures the extracted archive lands as a single
// version subfolder under <backendKey>/, matching the spec's nested layout.
// - If the archive contains exactly one top-level directory, that directory
//   becomes the version subfolder.
// - Otherwise, a version subfolder named after the asset is created and all
//   contents are placed inside it.
async function smartExtractBackend(opts: {
  archivePath: string
  backendKey: string
  backendType: string
  versionHint: string
  isTarGz: boolean
  // The engines folder to install into; the main one when not given.
  rootDir?: string
}): Promise<{ extractPath: string; versionDir: string }> {
  const mainBackend = opts.rootDir ?? await resolveMainBackendFolder()
  const typeDir = join(engineDir(mainBackend, opts.backendKey), opts.backendType)
  await fsPromises.mkdir(typeDir, { recursive: true })
  // Marks this directory as a TYPE folder (containing version subfolders)
  // rather than a version folder itself. Without this, scanBackendRoot has
  // no reliable way to tell "type/version/.../exe" apart from a legacy
  // "version/.../exe" whose exe happens to be nested a level or two deep
  // (e.g. inside a stray build/bin/ wrapper) -- both look identical to a
  // recursive exe search. Written every time (idempotent) in case an older
  // build of the app created this folder before the marker existed.
  try { await fsPromises.writeFile(join(typeDir, BACKEND_TYPE_MARKER), '') } catch {}

  // Extract into a temporary staging folder first so we can normalise structure.
  const staging = join(typeDir, `.staging-${Date.now()}`)
  await fsPromises.mkdir(staging, { recursive: true })
  try {
    if (opts.isTarGz) {
      await new Promise<void>((resolve, reject) => {
        const p = spawn('tar', ['-xzf', opts.archivePath, '-C', staging], { stdio: 'pipe' })
        p.on('error', reject)
        p.on('exit', code => code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}`)))
      })
    } else {
      await extractZip(opts.archivePath, staging)
    }
  } catch (err) {
    // Cleanup staging on failure.
    try { await rmrf(staging) } catch {}
    throw err
  }

  // Inspect the staging folder's top-level entries.
  const topEntries = await fsPromises.readdir(staging, { withFileTypes: true })
  let versionDir: string
  // The version folder name MUST match the release tag so the
  // version scanner can match it against the tracker payload and flip the
  // UI state to "Up to date". We always use opts.versionHint (the release tag)
  // as the final folder name, regardless of what the archive's internal
  // structure named the root folder (e.g. "build", "bin", etc.).
  const finalVersionName = installVersionName(typeDir, opts.versionHint || `version-${Date.now()}`)
  const dst = join(typeDir, finalVersionName)
  await rmrf(dst)
  await fsPromises.mkdir(dst, { recursive: true })
  if (topEntries.length === 1 && topEntries[0].isDirectory()) {
    // Single top-level folder — move its CONTENTS into the version dir (flattening
    // the generic "build"/"bin" wrapper into the version-named dir).
    const src = join(staging, topEntries[0].name)
    const innerEntries = await fsPromises.readdir(src, { withFileTypes: true })
    for (const e of innerEntries) {
      const s = join(src, e.name)
      const d = join(dst, e.name)
      try { await fsPromises.rename(s, d) } catch {}
    }
  } else {
    // Multiple entries at root — move all into the version dir.
    for (const e of topEntries) {
      const src = join(staging, e.name)
      const d = join(dst, e.name)
      try { await fsPromises.rename(src, d) } catch {}
    }
  }
  versionDir = dst
  try { await rmrf(staging) } catch {}
  return { extractPath: typeDir, versionDir }
}

// Async so deleting a large backend (thousands of files) never blocks the
// main process event loop.
async function rmrf(dir: string): Promise<void> {
  await fsPromises.rm(dir, { recursive: true, force: true })
}

function copyDirRecursive(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true })
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, e.name)
    const d = join(dst, e.name)
    if (e.isDirectory()) copyDirRecursive(s, d)
    else fsCopyFileSync(s, d)
  }
}

// renameSync fails with EXDEV when source and destination are on different
// filesystems/drives (common for external model folders on another disk),
// so fall back to a recursive copy + delete in that case.
async function moveDirRecursive(src: string, dst: string): Promise<void> {
  try {
    renameSync(src, dst)
  } catch (err: any) {
    if (err && err.code === 'EXDEV') {
      copyDirRecursive(src, dst)
      await rmrf(src)
    } else {
      throw err
    }
  }
}

// Auto-delete outdated backend versions in the same fork folder.
// After a new version is downloaded & extracted, any OLDER version in the
// same forkDir is removed to save disk space. The newly downloaded version
// is always kept. Versions without a parseable build number are left
// untouched (safety). This runs across ALL backend roots that contain the
// same fork folder name, so an update also cleans up copies in external
// backend folders.
// Auto-delete outdated backend versions in the same fork+type folder.
// After a new version is downloaded & extracted, any OLDER version in the
// same <backendKey>/<backendType>/ folder is removed to save disk space.
// Scoped to the SAME type deliberately -- different GPU-runtime variants of
// a fork have no meaningful version ordering relative to each other, only
// within themselves. The newly downloaded version is always kept. Versions
// without a parseable build number or semver are left untouched (safety). This runs
// across ALL backend roots that contain the same fork+type folder, so an
// update also cleans up copies in external backend folders.
// The Templates' pins, read straight from their files.
function readTemplatePins(): PinRef[] {
  try {
    return readdirSync(TEMPLATES_DIR).filter(f => f.endsWith('.json')).flatMap(f => {
      try {
        const t = forThisMachine(JSON.parse(readFileSync(join(TEMPLATES_DIR, f), 'utf-8')))
        return [{ engine: t.engine, backendKey: t.backendKey, backendType: t.backendType, backendVersion: t.backendVersion } as PinRef]
      } catch { return [] }
    })
  } catch { return [] }
}

// Whether a cleanup may delete an outdated install: only ones the app made, minus
// what Templates pin or the user asked to keep (see shared/engineCleanup.ts).
async function engineDeletionGuard(): Promise<(versionDir: string, ref: InstallRef) => Promise<boolean>> {
  const cleanup = (await loadSettings()).engineCleanup ?? DEFAULT_ENGINE_CLEANUP
  const pins = readTemplatePins()
  return async (versionDir, ref) => {
    const verdict = oldInstallVerdict(cleanup, {
      tracked: isAppInstall(versionDir),
      pinnedByTemplate: pins.some(p => pinNamesInstall(p, ref, canonicalKey)),
      kept: isKeptInstall(versionDir)
    })
    if (verdict.markKept) await setInstallKept(versionDir, true)
    return verdict.delete
  }
}

// Deletes what the app installed for one tracker entry on this system (marked
// installs and its own clone and build trees). A folder put there by hand, or a build
// made for another OS in a shared engines folder, stays.
async function removeTrackedEngineFiles(t: TrackedBackend): Promise<{ removed: string[]; kept: string[]; failed: string[] }> {
  const removed: string[] = []
  const kept: string[] = []
  const failed: string[] = []
  const drop = async (dir: string): Promise<void> => {
    try { await rmrf(dir); removed.push(dir) } catch { failed.push(dir) }
  }
  const hasSubdirs = (dir: string): boolean => {
    try { return readdirSync(dir, { withFileTypes: true }).some(e => e.isDirectory()) } catch { return false }
  }
  for (const root of await backendRoots()) {
    const forkDir = engineDir(root.dir, t.folderName)
    if (!isSafePath(root.dir, forkDir) || !existsSync(forkDir)) continue
    for (const entry of readdirSync(forkDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const entryDir = join(forkDir, entry.name)
      const own = (dir: string): boolean => isAppInstall(dir) && platformOfBuildDir(dir) === NATIVE_PLATFORM
      // A clone or a card engine's version folder is installed in place ...
      if (isAppInstall(entryDir)) { if (own(entryDir)) await drop(entryDir); else kept.push(entryDir); continue }
      // ... a type folder holds one folder per version.
      for (const v of readdirSync(entryDir, { withFileTypes: true })) {
        if (!v.isDirectory()) continue
        const versionDir = join(entryDir, v.name)
        if (own(versionDir)) await drop(versionDir)
        else kept.push(versionDir)
      }
      if (!hasSubdirs(entryDir)) await drop(entryDir)
    }
    // The app's own clone and CMake build trees for this system.
    const wd = workDirs(forkDir)
    await drop(wd.source)
    await drop(wd.buildRoot)
    const workRoot = join(forkDir, WORK_DIRNAME)
    if (existsSync(workRoot) && !hasSubdirs(workRoot)) await rmrf(workRoot)
    try { if (readdirSync(forkDir).length === 0) await rmrf(forkDir) } catch { /* in use */ }
  }
  return { removed: removed.filter(d => !existsSync(d)), kept, failed }
}

// Looks at every outdated install again with the current settings: one a Template no
// longer pins, or that the user no longer asked to keep, goes now rather than at the next update.
async function sweepOldEngineVersions(): Promise<string[]> {
  const deleted: string[] = []
  const settings = await loadSettings()
  const roots = await backendRoots()
  const mayDelete = await engineDeletionGuard()
  for (const t of settings.trackedBackends) {
    await pruneSupersededBuilds(roots.map(r => r.dir), t.folderName, line => { const m = /^Removed (.+?):/.exec(line); if (m) deleted.push(`${t.folderName}/${m[1]}`) }, false, mayDelete)
  }
  const done = new Set<string>()
  for (const root of roots) {
    for (const fork of listForkDirs(root.dir)) {
      if (fork.key.startsWith('.')) continue
      let types: import('fs').Dirent[]
      try { types = readdirSync(fork.dir, { withFileTypes: true }) } catch { continue }
      for (const type of types) {
        if (!type.isDirectory() || type.name.startsWith('.') || fork.exclude.has(type.name.toLowerCase()) || done.has(`${fork.key}/${type.name}`)) continue
        const typeDir = join(fork.dir, type.name)
        if (!existsSync(join(typeDir, BACKEND_TYPE_MARKER))) continue
        done.add(`${fork.key}/${type.name}`)
        const versions = readdirSync(typeDir, { withFileTypes: true })
          .filter(v => v.isDirectory() && !v.name.startsWith('.') && isComparableBackendVersion(v.name) && platformOfBuildDir(join(typeDir, v.name)) === NATIVE_PLATFORM)
          .map(v => v.name)
          .sort((a, b) => compareBackendVersions(b, a))
        if (versions.length > 1) deleted.push(...(await cleanupOldBackendVersions(fork.key, type.name, versions[0])).deleted)
      }
    }
  }
  // A clone is one install per root, so unlike version folders the sweep above never
  // sees it go outdated. When the tracker's clone lives in the starred folder, older
  // clones the app made in the other roots are leftovers: remove the ones that are
  // behind, unmodified, app-made, not kept or pinned, and not running. The clone the
  // tracker's updates write to (the starred folder's) is kept whatever it is, and
  // nothing is removed until it is on the tracker's latest, so "behind" stays a fact
  // about the clone rather than a guess at which of two unpushed commits is newer.
  for (const t of settings.trackedBackends) {
    if (t.kind !== 'git' || isBuiltinEngine(engineOf(t))) continue
    const latest = settings.engineLatest?.[t.folderName]?.commit?.trim().toLowerCase()
    if (!latest) continue
    const clones: string[] = []
    for (const root of await mainFirstBackendRoots()) {
      for (const c of gitEngineInstances(engineDir(root.dir, t.folderName), dir => existsSync(join(dir, '.git')))) {
        if (c.os && c.os !== NATIVE_PLATFORM) continue
        if (isSafePath(root.dir, c.path)) clones.push(c.path)
      }
    }
    if (clones.length < 2) continue
    const onLatest = (dir: string): boolean => {
      const c = (readHeadCommit(dir) ?? '').toLowerCase()
      return !!c && (latest.startsWith(c) || c.startsWith(latest))
    }
    if (!onLatest(clones[0])) continue
    const engineBusy = [...runningProcesses.values()].some(r => r.engine === engineOf(t))
    if (engineBusy) continue
    const emptied = new Set<string>()
    for (const dir of clones.slice(1)) {
      if (onLatest(dir) || [...runningProcesses.values()].some(r => r.cloneDir === dir)) continue
      if (!isAppInstall(dir) || isKeptInstall(dir) || (await installFacts({ path: dir, exe: '' })).dirty) continue
      if (!(await mayDelete(dir, { backendKey: t.folderName, backendType: null, name: basename(dir) }))) continue
      try {
        await rmrf(dir)
        deleted.push(`${t.folderName}/${basename(dir)}`)
        console.log(`[Backend cleanup] Removed outdated clone of "${t.name}" at ${dir} (behind ${clones[0]})`)
        emptied.add(dirname(dir))
      } catch (err) {
        console.error(`[Backend cleanup] Failed to remove clone ${dir}:`, String(err))
      }
    }
    // The engine folder goes with its last clone, like every other path that
    // removes installs (see removeTrackedEngineFiles).
    for (const forkDir of emptied) {
      try { if (readdirSync(forkDir).length === 0) await rmrf(forkDir) } catch { /* gone or in use */ }
    }
  }
  return deleted
}

async function cleanupOldBackendVersions(backendKey: string, backendType: string, newVersion: string): Promise<{ deleted: string[] }> {
  const deleted: string[] = []
  if (!isComparableBackendVersion(newVersion)) return { deleted } // not comparable, leave everything in place
  const roots = await backendRoots()
  const mayDelete = await engineDeletionGuard()
  for (const root of roots) {
    const typeDir = join(engineDir(root.dir, backendKey), backendType)
    if (!existsSync(typeDir)) continue
    let entries: import('fs').Dirent[]
    try { entries = readdirSync(typeDir, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (e.name === newVersion) continue
      // Skip staging folders.
      if (e.name.startsWith('.staging-')) continue
      // A build for another OS is never "outdated" by a build for this one.
      if (platformOfBuildDir(join(typeDir, e.name)) !== NATIVE_PLATFORM) continue
      if (isComparableBackendVersion(e.name) && compareBackendVersions(e.name, newVersion) < 0) {
        const oldDir = join(typeDir, e.name)
        if (!(await mayDelete(oldDir, { backendKey, backendType, name: e.name }))) continue
        try {
          await rmrf(oldDir)
          deleted.push(e.name)
          console.log(`[Backend cleanup] Deleted outdated version "${e.name}" (older than "${newVersion}") in ${typeDir}`)
        } catch (err) {
          console.error(`[Backend cleanup] Failed to delete "${e.name}":`, String(err))
        }
      }
    }
  }
  return { deleted }
}

// ==========================================================================
// App-quit cleanup
// ==========================================================================
// On quit, kill every still-running llama-server process tree so no orphan
// survives after XLM Studio closes and keeps its port (e.g. 1234) alive.
// Called from main/index.ts on `before-quit`.
function noteRunningEngines(): void {
  recordEngines(Array.from(runningProcesses.values()).flatMap(e => (e.proc.pid && e.dir ? [{ pid: e.proc.pid, dir: e.dir }] : [])))
}

export async function cleanupAllProcesses(): Promise<void> {
  proxyStarted = false
  reverseProxy?.close()
  carriers?.close()
  if (runningProcesses.size === 0) return
  const entries = Array.from(runningProcesses.entries())
  runningProcesses.clear()
  closeGateways()
  noteRunningEngines()
  // Stop polling timers + archive any still-active perf sessions before the
  // processes actually die, so their data gets persisted to history instead
  // of just vanishing.
  stopAllTracking()
  await Promise.all(entries.map(([_id, e]) => killProcessTree(e.proc, e.checkpointDirectory ? { graceMs: CHECKPOINT_DIRECTORY_STOP_GRACE_MS } : e.checkpointFile ? { graceMs: CHECKPOINT_STOP_GRACE_MS } : stopGrace(e.engine, 8000)).catch(() => {})))
}

// Peek at the running-process count so the quit handler can decide whether to
// defer the quit until cleanup finishes.
export function getRunningProcessCount(): number {
  return runningProcesses.size
}

// ==========================================================================
// IPC handlers
// ==========================================================================
// docs/engine-card-skill: the card instructions and the checker. Its examples are resources/engine-cards.
function cardSkillSourceDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources', 'engine-card-skill') : join(process.cwd(), 'docs', 'engine-card-skill')
}

function shippedCardsDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources', 'engine-cards') : join(process.cwd(), 'resources', 'engine-cards')
}

function cardGuidePath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'resources', 'engine-cards.md') : join(process.cwd(), 'docs', 'engine-cards.md')
}

function cardSkillSources(): CardSkillSources {
  return { skillSourceDir: cardSkillSourceDir(), guidePath: cardGuidePath(), cardsDir: shippedCardsDir() }
}

async function cardSkillMachine(): Promise<CardSkillMachine> {
  return { cardsDir: customCardsDir(), enginesDir: await resolveMainBackendFolder(), platform: process.platform }
}

function broadcastEngineCards(): void {
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) win.webContents.send('engine-cards-changed')
  })
}

// Set by registerIpcHandlers: the chat of a running engine for the web UI (see webui/index.ts).
export let openRemoteChat: ((port: number, access: Pick<ChatUiRequest, 'authorize' | 'tls'>, name?: string, template?: ChatTemplateContext) => Promise<{ port: number; path: string } | null>) | null = null

export function registerIpcHandlers(): void {
  initEngineCards(
    app.isPackaged ? join(process.resourcesPath, 'resources', 'engine-cards') : join(process.cwd(), 'resources', 'engine-cards'),
    join(DATA_ROOT, 'engine-cards'),
    broadcastEngineCards,
    () => (loadEngineCommandsSchema('llama.cpp')?.categories ?? []).flatMap(c => c.commands.flatMap(x => [x.arg, ...(x.aliases ?? [])]))
  )
  ipcMain.handle('get-engine-cards', () => listLoadedCards().map(c => ({
    id: c.id, label: c.card?.label ?? c.fork?.label ?? c.id, description: c.card?.description ?? c.fork?.description, folder: c.card?.engine.folder, native: c.card?.native,
    kind: c.kind, repo: c.fork?.source.repo, branch: c.fork?.source.branch,
    paramCount: (c.card?.params ?? c.fork?.params)?.categories.reduce((n, cat) => n + cat.commands.length, 0) ?? 0,
    file: c.file, source: c.source, valid: !!(c.card || c.fork), card: c.card, replaces: !!c.replaces, errors: c.errors, warnings: c.warnings,
    launcher: c.card ? cardLauncherFile(c.card, process.platform) : null
  })))
  ipcMain.handle('refresh-engine-cards', () => { refreshEngineCards(); broadcastEngineCards() })
  ipcMain.handle('open-engine-cards-folder', () => shell.openPath(customCardsDir()))
  ipcMain.handle('open-engine-folder', async (_e, cardId: string) => {
    const card = engineCardOf(cardId)
    if (!card) return 'Engine card not loaded'
    const dir = join(await resolveMainBackendFolder(), card.engine.folder)
    await fsPromises.mkdir(dir, { recursive: true })
    return shell.openPath(dir)
  })
  // The skill that teaches an agent to write an engine card (Settings > Engines > Engine Cards).
  // Runs the installed build of a fork with --help and reports the card's
  // parameters it does not mention, so a flag the fork dropped or renamed shows.
  ipcMain.handle('check-fork-card', async (_e, cardId: string): Promise<{ checked: number; missing: string[]; build?: string; error?: string }> => {
    const fork = activeForkCards().find(f => f.id === cardId)
    if (!fork) return { checked: 0, missing: [], error: 'Fork card not loaded' }
    const s = await loadSettings()
    const tracked = s.trackedBackends.find(t => t.fromCard === cardId)
    const build = tracked ? (await listBackendsImpl()).find(b => b.backendKey === tracked.folderName) : undefined
    if (!build) return { checked: 0, missing: [], error: 'No installed build of this fork yet. Install it in the Engine Tracker first.' }
    const exe = join(build.path, build.exe)
    const text = await new Promise<string>(resolve => {
      execFile(exe, ['--help'], { cwd: build.path, env: { ...process.env, ...(engineRuntimeEnv(build.path) ?? {}) }, timeout: 30000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (_err, stdout, stderr) => resolve(`${stdout || ''}${stderr || ''}`))
    })
    if (!text.trim()) return { checked: 0, missing: [], build: build.name, error: `${build.exe} printed no help text.` }
    const params = (fork.params?.categories ?? []).flatMap(c => c.commands)
    return { checked: params.length, missing: missingFromHelp(params, text), build: build.name }
  })
  // Read a template's CURRENT name directly from disk, by id — used so
  // session tracking always reflects live renames rather than a name
  // snapshotted at session-start (same pattern as LogsView.tsx's liveName()).
  function getLiveTemplateName(templateId: string): string | undefined {
    try {
      const fp = join(TEMPLATES_DIR, `${templateId}.json`)
      if (!existsSync(fp)) return undefined
      const t = JSON.parse(readFileSync(fp, 'utf-8'))
      return t?.name
    } catch { return undefined }
  }
  void syncBuildToolsPath()
  initWatchdog(APP_ROOT)
  initPerfMonitor(DATA_ROOT, {
    getLiveTemplateName,
    isServerReady: (id) => serverReadyFlags.get(id) === true,
    onNote: (id, name, message) => emitAppLog(id, name, message),
    getMaxSessions: () => {
      try {
        const s: any = readSharedSettings() ?? JSON.parse(readFileSync(SETTINGS_PATH, 'utf-8'))
        const n = Number(s?.modelDefaults?.perfMaxSessions)
        return isNaN(n) || n < 1 ? 20 : n
      } catch { return 20 }
    },
    // Persist first/average tok-s from the just-ended session onto the
    // Template itself (not just the perf-session file), so info-templates /
    // display-ts and the Templates list can read it instantly without
    // loading session history.
    onSessionEnded: (templateId, summary) => {
      try {
        const fp = join(TEMPLATES_DIR, `${templateId}.json`)
        if (!existsSync(fp)) return
        const t = JSON.parse(readFileSync(fp, 'utf-8'))
        t.lastSessionFirstTps = summary.firstTps
        t.lastSessionAvgTps = summary.avgTps
        t.lastSessionAt = summary.endedAt
        writeFileSyncAtomic(fp, JSON.stringify(t, null, 2))
        // Without this broadcast, the renderer's in-memory copy of this
        // Template never learns about the stats we just wrote — and the
        // very next save that goes through the renderer (any of
        // CmdParamsEditor's several automatic background-sync effects fire
        // easily, just from the card being open) would silently overwrite
        // this file with that stale, stats-less copy, wiping out
        // display-ts' data again immediately after every single session.
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('templates-changed')
        })
      } catch {}
    }
  })
  registerPerfHandlers()
  initGithubToken(APP_ROOT)
  initBuildToolsState(APP_ROOT)

  // Paths extraction was already started for in this session. A file that
  // fails to parse is never cached, so without this every model listing would
  // retry it.
  const metadataAttempted = new Set<string>()
  function extractMissingMetadata(paths: Iterable<string>): void {
    for (const p of paths) {
      if (metadataAttempted.has(p)) continue
      if (metadataCache[p]?.schemaVersion === METADATA_SCHEMA_VERSION) continue
      metadataAttempted.add(p)
      void getGgufMetadataImpl(p).catch(() => {})
    }
  }

  // ----- Models: smart grouped listing -----
  // Points each stopped Template whose model is not among the detected ones (the card's "Missing
  // File") at the detected model with the same file name, and its projector along with it.
  async function reconnectMissingModels(groups: ModelGroup[]): Promise<void> {
    if (!groups.some(g => g.models.length)) return
    let changed = false
    for (const t of listTemplatesImpl()) {
      const modelPath = typeof t.modelPath === 'string' ? t.modelPath : ''
      if (!modelPath || runningProcesses.has(t.id) || groups.some(g => g.models.some(m => modelEntryHasPath(m, modelPath)))) continue
      const found = findSameNamedModel(modelPath, groups)
      if (!found) continue
      const next: Record<string, any> = { ...t, modelPath: found.path }
      delete next._file
      const mmproj = typeof t.args?.['--mmproj'] === 'string' ? t.args['--mmproj'] : ''
      if (mmproj && !found.group.mmprojs.some(m => m.path === mmproj)) {
        const moved = findSameNamedMmproj(mmproj, found.group)
        if (moved) next.args = { ...t.args, '--mmproj': moved }
      }
      try {
        writeFileSyncAtomic(join(TEMPLATES_DIR, `${t.id}.json`), JSON.stringify(fromThisMachine(next, null), null, 2))
        changed = true
      } catch { /* the Template keeps its old path */ }
    }
    if (changed) BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('templates-changed') })
  }

  async function listModelsImpl(): Promise<ModelGroup[]> {
    const settings = await loadSettings()
    // Build the ordered list of model roots: main (starred) folder first if it
    // is an external folder, then default MODELS_DIR, then remaining external
    // folders. Deduplicate by resolved path.
    const seen = new Set<string>()
    const roots: { dir: string; external: boolean }[] = []
    const push = (dir: string, external: boolean) => {
      const r = resolve(dir)
      if (seen.has(r)) return
      seen.add(r)
      roots.push({ dir, external })
    }
    // Default models dir is always scanned.
    push(MODELS_DIR, false)
    // External folders.
    const sortedExt = sortExternalFolders(settings.externalModelFolders, settings.mainModelFolder)
    for (const f of sortedExt) if (existsSync(f)) push(f, true)

    const groups: ModelGroup[] = []
    const seenGroups = new Set<string>()
    for (const root of roots) {
      const gs = await scanModelRoot(root.dir, root.external)
      for (const g of gs) {
        const key = resolve(g.folderPath)
        if (seenGroups.has(key)) continue
        seenGroups.add(key)
        groups.push({ ...g, rootPath: root.dir })
      }
    }
    await reconnectMissingModels(groups)
    // Prune the metadata cache — delete entries for model files that
    // are no longer detected (e.g. deleted / moved). mmproj files are never
    // cached (they're not models), so they're naturally absent.
    const detectedPaths = new Set<string>()
    for (const g of groups) for (const m of g.models) detectedPaths.add(m.path)
    let pruned = false
    for (const cachedPath of Object.keys(metadataCache)) {
      if (!detectedPaths.has(cachedPath) || !existsSync(cachedPath)) {
        delete metadataCache[cachedPath]
        pruned = true
      }
    }
    if (pruned) saveMetadataCache()
    else scheduleMetadataBackup()
    // Delete any KV cache checkpoint whose model is no longer detected --
    // see pruneCheckpointsForMissingModels: unconditional, not gated behind
    // the redundant-checkpoints confirm/auto-delete setting.
    pruneCheckpointsForMissingModels(detectedPaths)
    void refreshStrataVerdicts()
    extractMissingMetadata(detectedPaths)
    return groups
  }
  ipcMain.handle('list-models', async () => listModelsImpl())

  // Return the full metadata cache so the renderer can bulk-load it
  // (instant access, no re-extraction on every view).
  ipcMain.handle('get-metadata-cache', async () => metadataCache)

  // "Reextract model data" — wipe the ENTIRE persisted metadata
  // cache (every model, regardless of schema version) so the next
  // get-gguf-metadata call for each one is forced to re-run extraction from
  // scratch. This is the manual counterpart to the schema-version auto-
  // invalidation (see METADATA_SCHEMA_VERSION) — useful any time the user
  // suspects stale/incorrect cached data for a reason the schema bump
  // wouldn't catch (e.g. a model file was silently replaced in place with
  // the same path). Returns how many entries were cleared.
  ipcMain.handle('clear-metadata-cache', async () => {
    const count = Object.keys(metadataCache).length
    metadataCache = {}
    metadataAttempted.clear()
    await removeMetadataBackups(await modelFolders())
    saveMetadataCache()
    return { success: true, cleared: count }
  })

  // Re-reads one model. The copy kept in its models folder goes too, or it would be restored as it was.
  ipcMain.handle('reextract-model-metadata', async (_e, modelPath: string) => {
    const paths = ggufPresentShards(modelPath)
    if (!paths.includes(modelPath)) paths.push(modelPath)
    for (const p of paths) {
      delete metadataCache[p]
      metadataAttempted.delete(p)
    }
    await removeMetadataBackupEntries(await modelFolders(), paths)
    saveMetadataCache()
    const meta = await getGgufMetadataImpl(modelPath)
    return meta?.error ? { success: false, error: String(meta.error) } : { success: true, meta }
  })

  const runningModelPaths = () => [...runningProcesses.values()].map(r => r.modelPath).filter((p): p is string => !!p)
  ipcMain.handle('describe-model-folder', async (_e, folderPath: string) => describeModelFolder(await modelFolders(), folderPath, runningModelPaths()))
  ipcMain.handle('delete-model-folder', async (_e, folderPath: string) => {
    const res = await deleteModelFolder(await modelFolders(), folderPath, runningModelPaths())
    // Listing again drops the cached metadata and KV checkpoints of what is gone.
    if (res.success) await listModelsImpl()
    return res
  })

  ipcMain.handle('list-external-model-folders', async () => {
    const s = await loadSettings()
    return sortExternalFolders(s.externalModelFolders, s.mainModelFolder)
  })
  ipcMain.handle('get-main-model-folder', async () => {
    const folder = await resolveMainModelFolder()
    return { folder, isDefault: folder === MODELS_DIR }
  })
  ipcMain.handle('set-main-model-folder', async (_e, folder: string) => {
    const s = await loadSettings()
    s.mainModelFolder = s.externalModelFolders.includes(folder) ? folder : null
    await saveSettings(s)
    return { success: true, mainModelFolder: s.mainModelFolder }
  })
  ipcMain.handle('add-external-model-folder', async () => {
    const r = await dialog.showOpenDialog({ title: 'Add External Model Folder', properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths.length) return { success: false }
    const folder = r.filePaths[0]
    const s = await loadSettings()
    if (!s.externalModelFolders.includes(folder)) {
      // The first folder in an empty list becomes the main (starred) one.
      if (s.externalModelFolders.length === 0) s.mainModelFolder = folder
      s.externalModelFolders.push(folder)
      await saveSettings(s)
    }
    return { success: true, folders: sortExternalFolders(s.externalModelFolders, s.mainModelFolder), mainFolder: s.mainModelFolder }
  })
  ipcMain.handle('remove-external-model-folder', async (_e, folder: string) => {
    const s = await loadSettings()
    s.externalModelFolders = s.externalModelFolders.filter(f => f !== folder)
    if (s.mainModelFolder === folder) s.mainModelFolder = null
    await saveSettings(s)
    return { success: true, folders: sortExternalFolders(s.externalModelFolders, s.mainModelFolder) }
  })

  // Moves every model-group subfolder of an external model root (i.e. one
  // that scanModelFolder recognises as containing models, an mmproj file, or
  // speculative-decoding sidecars) into the main model folder, folder and
  // all. Loose model files sitting directly at the root (not in their own
  // subfolder) are left alone, since there's no per-model folder to migrate.
  ipcMain.handle('migrate-model-folders', async (_e, rootFolder: string) => {
    try {
      const s = await loadSettings()
      if (!s.externalModelFolders.includes(rootFolder)) {
        return { success: false, error: 'Not a registered external model folder' }
      }
      const mainFolder = await resolveMainModelFolder()
      if (resolve(rootFolder) === resolve(mainFolder)) {
        return { success: false, error: 'This is already the main model folder' }
      }
      let entries: import('fs').Dirent[]
      try {
        entries = readdirSync(rootFolder, { withFileTypes: true })
      } catch (err) {
        return { success: false, error: String(err) }
      }
      const migrated: string[] = []
      const failed: string[] = []
      for (const e of entries) {
        if (!e.isDirectory()) continue
        const srcDir = join(rootFolder, e.name)
        const group = await scanModelFolder(srcDir, true)
        if (!group) continue
        let destDir = join(mainFolder, e.name)
        if (existsSync(destDir)) {
          // Name collision with something already in the main folder — suffix
          // rather than clobber a folder that happens to share the name.
          let n = 2
          while (existsSync(join(mainFolder, `${e.name} (${n})`))) n++
          destDir = join(mainFolder, `${e.name} (${n})`)
        }
        try {
          await moveDirRecursive(srcDir, destDir)
          migrated.push(e.name)
        } catch (err) {
          failed.push(e.name)
        }
      }
      return { success: true, migrated, failed }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })

  // ----- Model file operations (operate on individual files) -----
  ipcMain.handle('delete-model', async (_e, filePath: string, onlyThisFile?: boolean) => {
    try {
      // Allow deletion inside MODELS_DIR or any external model folder.
      const s = await loadSettings()
      const allowed = [MODELS_DIR, ...s.externalModelFolders]
      if (!allowed.some(b => isSafePath(b, filePath))) return { success: false, error: 'Access denied' }
      // A model split into shards is deleted whole, since a set missing a
      // shard is of no use, unless one shard file was asked for by itself.
      const files = onlyThisFile ? [filePath] : ggufPresentShards(filePath)
      for (const file of files) unlinkSync(file)
      // Remove the cached metadata for the deleted model file.
      if (files.some(file => metadataCache[file])) {
        for (const file of files) delete metadataCache[file]
        saveMetadataCache()
      }
      // Same reasoning as the list-models prune: a checkpoint for a model
      // that's just been deleted has nothing left to restore into.
      pruneCheckpointsForMissingModels(new Set(
        (await listModelsImpl()).flatMap(g => g.models.map(m => m.path)).filter(p => !files.includes(p))
      ))
      const dir = dirname(filePath)
      // Remove the now-empty model folder (but never the storage roots themselves).
      const isRoot = [MODELS_DIR, ...s.externalModelFolders].some(b => resolve(dir) === resolve(b))
      if (!isRoot) {
        try { if (readdirSync(dir).length === 0) rmdirSync(dir) } catch {}
      }
      return { success: true }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })
  ipcMain.handle('rename-model', async (_e, oldPath: string, newName: string) => {
    try {
      const s = await loadSettings()
      const allowed = [MODELS_DIR, ...s.externalModelFolders]
      if (!allowed.some(b => isSafePath(b, oldPath))) return { success: false, error: 'Access denied' }
      const dir = dirname(oldPath)
      // Every shard of a split model is renamed with the set, each keeping its
      // own number, so the set still loads from its first shard.
      const set = parseShardName(basename(oldPath))
      if (set && set.total > 1) {
        const moves = ggufPresentShards(oldPath).map(from => {
          const shard = parseShardName(basename(from))!
          return { from, to: join(dir, shardName({ prefix: newName, total: set.total, ext: set.ext }, shard.index)) }
        })
        for (const { from, to } of moves) {
          if (!allowed.some(b => isSafePath(b, to))) return { success: false, error: 'Access denied' }
          if (from !== to && existsSync(to)) return { success: false, error: `${basename(to)} already exists` }
        }
        for (const { from, to } of moves) renameSync(from, to)
        return { success: true, newPath: moves[0].to }
      }
      const newPath = join(dir, newName + extname(oldPath))
      if (!allowed.some(b => isSafePath(b, newPath))) return { success: false, error: 'Access denied' }
      renameSync(oldPath, newPath)
      return { success: true, newPath }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })

  // ----- Model downloads (route to main folder, LM-Studio style) -----
  // Recover any download the journal remembers as interrupted before the
  // handlers below can be invoked, so listModelDownloadsImpl's very first
  // call already reflects it.
  reconcileModelDownloadJournal()
  ipcMain.handle('start-model-download', async (_event, opts: {
    url: string
    filename: string
    repoId?: string
    modelFolder?: string
  }) => enqueueModelDownload(opts))
  ipcMain.handle('pause-model-download', (_e, id: string) => pauseModelDownloadImpl(id))
  ipcMain.handle('resume-model-download', (_e, id: string) => resumeModelDownloadImpl(id))
  ipcMain.handle('cancel-model-download', (_e, id: string) => cancelModelDownloadImpl(id))
  ipcMain.handle('list-model-downloads', () => listModelDownloadsImpl())

  // ----- Backends: smart fork-aware listing -----
  // ----- Engines put into the engines folder by hand -----
  // Found, checked, classified and moved into the app's layout, inside the folder they were dropped
  // in (see engineAdopt.ts), before the folders are listed, at most every 15 seconds. What was moved and what could not be is kept
  // for the Settings > Engines page.
  const adoptionNotes: AdoptReport & { identical: DuplicateGroup[] } = { adopted: [], conflicts: [], unchecked: [], identical: [] }
  let lastIdenticalSignature = ''
  // Every install found by the last listing, including the copies it hides.
  let lastScan: BackendVersion[] = []
  let adoptionAt = 0
  let adoptionRun: Promise<void> | null = null
  async function adoptLooseEnginesNow(force = false): Promise<void> {
    if (adoptionRun) return adoptionRun
    if (!force && Date.now() - adoptionAt < 15000) return
    adoptionAt = Date.now()
    adoptionRun = (async () => {
      try {
        const s = await loadSettings()
        const roots = [await resolveMainBackendFolder(), ...s.externalBackendFolders.filter(f => existsSync(f))]
        const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
        const tracked = s.trackedBackends.map(t => ({ folderName: t.folderName, engine: engineOf(t), kind: t.kind === 'git' ? 'git' as const : 'release' as const, repo: t.repo }))
        const ignore = [STRATA_DATA_DIRNAME, ...activeEngineCards().map(c => c.engine.folder)]
        const deps: AdoptDeps = {
            discoverExe: dir => discoverBackendExe(dir),
            isNative: dir => platformOfBuildDir(dir) === NATIVE_PLATFORM,
            isStrataClone: dir => looksLikeStrataClone(dir),
            // Nothing moves while an engine is being installed or built.
            isInstalling: () => activeBuild !== null || cardInstalls.size > 0,
            cloneOs: dir => cloneOsOf(dir),
            isBusy: dir => Array.from(runningProcesses.values()).some(r => [r.cloneDir, r.proc.spawnfile].some(f => !!f && norm(f).startsWith(norm(dir) + '/') || (!!f && norm(f) === norm(dir)))),
            probeVersion: (exe, cwd) => new Promise<string | null>(resolve => {
              execFile(exe, ['--version'], { cwd, env: { ...process.env, ...(engineRuntimeEnv(cwd) ?? {}) }, timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024 },
                (err, stdout, stderr) => { const text = `${stdout || ''}${stderr || ''}`; resolve(err && !text.trim() ? null : text) })
            })
        }
        // Each engines folder is classified in place: an engine dropped into one stays in that one.
        const report: AdoptReport = { adopted: [], conflicts: [], unchecked: [] }
        for (const root of roots) {
          // The llama.cpp engines of an earlier layout go into the llama.cpp folder first, so that what is
          // dropped in next is placed with them.
          const old = await adoptOldLayout(root, tracked, deps)
          report.adopted.push(...old.adopted); report.conflicts.push(...old.conflicts); report.unchecked.push(...old.unchecked)
          const r = await adoptLooseEngines(root, tracked, ignore, deps)
          report.adopted.push(...r.adopted); report.conflicts.push(...r.conflicts); report.unchecked.push(...r.unchecked)
        }
        adoptionNotes.adopted = [...report.adopted, ...adoptionNotes.adopted].slice(0, 20)
        adoptionNotes.conflicts = report.conflicts
        adoptionNotes.unchecked = report.unchecked
        for (const a of report.adopted) console.log(`[engines] adopted ${a.label}: ${a.from} -> ${a.to}`)
        for (const c of report.conflicts) console.warn(`[engines] ${c.label} in ${c.from} is already installed at ${c.existing}`)
        if (report.adopted.length) BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
      } catch (err) {
        console.warn('[engines] could not look for engines put in by hand:', err)
      } finally { adoptionRun = null }
    })()
    return adoptionRun
  }
  ipcMain.handle('get-engine-adoption', () => adoptionNotes)
  ipcMain.handle('scan-engines', async () => { await adoptLooseEnginesNow(true); return adoptionNotes })

  async function listBackendsImpl(): Promise<BackendVersion[]> {
    await adoptLooseEnginesNow()
    const roots = await backendRoots()
    const all: BackendVersion[] = []
    for (let i = 0; i < roots.length; i++) {
      const versions = await scanBackendRoot(roots[i].dir, roots[i].external, i)
      all.push(...versions)
    }
    // Sort: by backendKey then version desc (numeric prefix if present).
    all.sort((a, b) => {
      if (a.backendKey !== b.backendKey) return a.backendKey.localeCompare(b.backendKey)
      return compareBackendVersions(b.version, a.version)
    })
    // Copies of one version: identical ones are listed once, differing ones are told apart,
    // and versions older than the tracker's latest are called old (shared/engineVariants.ts).
    lastScan = all
    const facts = new Map<string, VariantFacts>()
    for (const group of variantGroups(all)) {
      if (group.length < 2) continue
      for (const b of group) facts.set(b.id, await installFacts(b))
    }
    const latest = (await loadSettings()).engineLatest ?? {}
    const resolved = resolveVariants(all, facts, b => latest[b.backendKey])
    adoptionNotes.identical = resolved.duplicates
    const signature = JSON.stringify(resolved.duplicates)
    if (signature !== lastIdenticalSignature) {
      lastIdenticalSignature = signature
      for (const d of resolved.duplicates) console.warn(`[engines] ${d.label} is installed more than once with identical files: ${[d.kept, ...d.hidden].join(', ')}. Only ${d.kept} is listed; delete the others.`)
    }
    return resolved.builds
  }
  ipcMain.handle('list-backends', async () => listBackendsImpl())
  ipcMain.handle('delete-backend', async (_e, backendId: string) => {
    try {
      // backendId = `${rootIndex}::${backendKey}::${version}` (legacy 2-level
      // layout) or `${rootIndex}::${backendKey}::${backendType}::${version}`
      // (multi-type layout -- see scanBackendRoot).
      const parts = backendId.split('::')
      if (parts.length < 3) return { success: false, error: 'Invalid backend id' }
      const rootIndex = parseInt(parts[0], 10)
      const backendKey = parts[1]
      const roots = await backendRoots()
      const root = roots[rootIndex]
      if (!root) return { success: false, error: 'Backend root not found' }
      const versionDir = parts.length >= 4
        ? join(engineDir(root.dir, backendKey), parts[2], parts.slice(3).join('::'))
        : join(engineDir(root.dir, backendKey), parts.slice(2).join('::'))
      // Safety: must stay within this root.
      if (!isSafePath(root.dir, versionDir)) return { success: false, error: 'Access denied' }
      await rmrf(versionDir)
      return { success: true }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })
  // Deletes every installed version of one backend variant (e.g. all "cuda"
  // installs of a fork) at once -- used by the tracker dropdown's per-type
  // trash icon, which manages a whole variant rather than one version.
  // Removes the builds of one type made for one OS (this machine's by
  // default). The type folder goes too once no build is left in it, so a
  // build for the other OS in the same folder is never touched.
  ipcMain.handle('delete-backend-type', async (_e, opts: { backendKey: string; backendType: string; platform?: string }) => {
    try {
      const platform = (opts.platform === 'windows' || opts.platform === 'linux' || opts.platform === 'macos') ? opts.platform : NATIVE_PLATFORM
      const roots = await backendRoots()
      let deletedAny = false
      for (const root of roots) {
        const typeDir = join(engineDir(root.dir, opts.backendKey), opts.backendType)
        if (!isSafePath(root.dir, typeDir) || !existsSync(typeDir)) continue
        for (const v of readdirSync(typeDir, { withFileTypes: true })) {
          if (!v.isDirectory()) continue
          const versionDir = join(typeDir, v.name)
          if (!v.name.startsWith('.staging-') && platformOfBuildDir(versionDir) !== platform) continue
          await rmrf(versionDir)
          deletedAny = true
        }
        const left = readdirSync(typeDir, { withFileTypes: true }).some(v => v.isDirectory())
        if (!left) await rmrf(typeDir)
        // The CMake build tree of this type is only useful for rebuilding it.
        if (platform === NATIVE_PLATFORM) await rmrf(workDirs(engineDir(root.dir, opts.backendKey)).build(opts.backendType))
      }
      return { success: true, deleted: deletedAny }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })

  // ----- Backends: external folders (mirrors model folders mechanics) -----
  ipcMain.handle('list-external-backend-folders', async () => {
    const s = await loadSettings()
    return sortExternalFolders(s.externalBackendFolders, s.mainBackendFolder)
  })
  ipcMain.handle('get-main-backend-folder', async () => {
    const folder = await resolveMainBackendFolder()
    return { folder, isDefault: folder === BACKEND_DIR }
  })
  ipcMain.handle('set-main-backend-folder', async (_e, folder: string) => {
    const s = await loadSettings()
    s.mainBackendFolder = s.externalBackendFolders.includes(folder) ? folder : null
    setAppCudaFolder(s.mainBackendFolder && existsSync(s.mainBackendFolder) ? s.mainBackendFolder : BACKEND_DIR)
    await saveSettings(s)
    return { success: true, mainBackendFolder: s.mainBackendFolder }
  })
  ipcMain.handle('add-external-backend-folder', async () => {
    const r = await dialog.showOpenDialog({ title: 'Add External Backend Folder', properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths.length) return { success: false }
    const folder = r.filePaths[0]
    const s = await loadSettings()
    if (!s.externalBackendFolders.includes(folder)) {
      if (s.externalBackendFolders.length === 0) s.mainBackendFolder = folder
      s.externalBackendFolders.push(folder)
      await saveSettings(s)
    }
    return { success: true, folders: sortExternalFolders(s.externalBackendFolders, s.mainBackendFolder), mainFolder: s.mainBackendFolder }
  })
  ipcMain.handle('remove-external-backend-folder', async (_e, folder: string) => {
    const s = await loadSettings()
    s.externalBackendFolders = s.externalBackendFolders.filter(f => f !== folder)
    if (s.mainBackendFolder === folder) s.mainBackendFolder = null
    await saveSettings(s)
    return { success: true, folders: sortExternalFolders(s.externalBackendFolders, s.mainBackendFolder) }
  })

  // ----- KV Cache Checkpoint folders (same star/main mechanics) -----
  ipcMain.handle('list-external-checkpoint-folders', async () => {
    const s = await loadSettings()
    const cfg = s.kvCacheCheckpoints || DEFAULT_KV_CACHE_CHECKPOINTS
    return sortExternalFolders(cfg.externalFolders, cfg.mainFolder)
  })
  ipcMain.handle('get-main-checkpoint-folder', async () => {
    const folder = await resolveCheckpointFolder()
    return { folder, isDefault: folder === CHECKPOINTS_DIR }
  })
  ipcMain.handle('set-main-checkpoint-folder', async (_e, folder: string) => {
    const s = await loadSettings()
    const cfg = s.kvCacheCheckpoints || { ...DEFAULT_KV_CACHE_CHECKPOINTS }
    cfg.mainFolder = cfg.externalFolders.includes(folder) ? folder : null
    s.kvCacheCheckpoints = cfg
    await saveSettings(s)
    return { success: true, mainFolder: cfg.mainFolder }
  })
  ipcMain.handle('add-external-checkpoint-folder', async () => {
    const r = await dialog.showOpenDialog({ title: 'Add Checkpoint Folder', properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths.length) return { success: false }
    const folder = r.filePaths[0]
    const s = await loadSettings()
    const cfg = s.kvCacheCheckpoints || { ...DEFAULT_KV_CACHE_CHECKPOINTS }
    if (!cfg.externalFolders.includes(folder)) {
      if (cfg.externalFolders.length === 0) cfg.mainFolder = folder
      cfg.externalFolders.push(folder)
    }
    s.kvCacheCheckpoints = cfg
    await saveSettings(s)
    return { success: true, folders: sortExternalFolders(cfg.externalFolders, cfg.mainFolder), mainFolder: cfg.mainFolder }
  })
  ipcMain.handle('remove-external-checkpoint-folder', async (_e, folder: string) => {
    const s = await loadSettings()
    const cfg = s.kvCacheCheckpoints || { ...DEFAULT_KV_CACHE_CHECKPOINTS }
    cfg.externalFolders = cfg.externalFolders.filter(f => f !== folder)
    if (cfg.mainFolder === folder) cfg.mainFolder = null
    s.kvCacheCheckpoints = cfg
    await saveSettings(s)
    return { success: true, folders: sortExternalFolders(cfg.externalFolders, cfg.mainFolder) }
  })

  // ----- KV Cache Checkpoint settings + redundant-checkpoint scan -----
  ipcMain.handle('radiance-model', async (_e, modelPath: string) => {
    try {
      return { model: await readRadianceModel(modelPath), pinLimitMB: await pinLimitMB() }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  })
  ipcMain.handle('card-auto-args', async (_e, engine: EngineId, o: { modelPath: string; templateName: string; checkpointMode?: CheckpointMode; args: Record<string, unknown> }) => {
    const card = engineDef(engine).card
    return card ? cardAutoArgs(card, o) : {}
  })
  ipcMain.handle('get-kv-cache-checkpoints', async () => {
    const s = await loadSettings()
    return s.kvCacheCheckpoints || { ...DEFAULT_KV_CACHE_CHECKPOINTS }
  })
  ipcMain.handle('set-kv-cache-checkpoints', async (_e, opts: Partial<KvCacheCheckpointSettings>) => {
    const s = await loadSettings()
    s.kvCacheCheckpoints = migrateKvCacheCheckpoints({ ...(s.kvCacheCheckpoints || DEFAULT_KV_CACHE_CHECKPOINTS), ...opts })
    await saveSettings(s)
    return { success: true }
  })
  // Recomputed fresh from the current mode + Templates + index every call --
  // see computeRedundantCheckpoints. The renderer re-runs this on mount, on
  // a mode change, and on 'templates-changed' (already broadcast by every
  // template save/delete), which is what makes the model-switched-under-a-
  // Template and Template-deleted cases surface here without any separate
  // event wiring.
  ipcMain.handle('scan-redundant-checkpoints', async () => {
    const s = await loadSettings()
    const mode = s.kvCacheCheckpoints?.mode || 'model'
    const templates = listTemplatesImpl()
    const redundant = computeRedundantCheckpoints(mode, templates)
    return redundant.map(r => ({
      file: r.file, reason: r.reason, tokens: r.entry.tokens,
      modelName: basename(r.entry.modelPath), templateName: r.entry.templateName, mode: r.entry.mode
    }))
  })
  ipcMain.handle('delete-redundant-checkpoints', async (_e, files: string[]) => {
    let deleted = 0
    for (const f of files) {
      if (!checkpointIndex[f]) continue
      try { if (existsSync(f)) unlinkSync(f) } catch {}
      delete checkpointIndex[f]
      deleted++
    }
    if (deleted > 0) saveCheckpointIndex()
    return { success: true, deleted }
  })

  // ----- Backends: tracked repos (Backends Tracker) -----
  async function listTrackedBackendsImpl() {
    const s = await loadSettings()
    return s.trackedBackends
  }
  ipcMain.handle('list-tracked-backends', async () => listTrackedBackendsImpl())
  ipcMain.handle('add-tracked-backend', (_e, link: string, manualEngine?: string) => addTrackedFromLink(link, manualEngine))
  // Every card the app can place an engine by: custom and card engines, and the cards of its own engines.
  function cardsForEngines(): EngineCard[] {
    return [...activeEngineCards(), nativeCardOf('strata'), nativeCardOf('llama.cpp')].filter((c): c is EngineCard => !!c)
  }
  async function addTrackedFromLink(link: string, manualEngine?: string): Promise<{ success: boolean; error?: string; tracked?: TrackedBackend }> {
    const trimmed = (link || '').trim()
    if (!trimmed) return { success: false, error: 'Empty link' }
    // Accept "owner/repo", "owner/repo@branch" or a full github URL (which may
    // point at a branch with /tree/<branch>).
    const parsed = parseRepoLink(trimmed)
    if (!parsed) return { success: false, error: 'Unrecognised GitHub link. Use https://github.com/owner/repo or owner/repo.' }
    const repo = parsed.repo
    // The branch is only kept when it is not the repo's default one: an entry
    // without a branch always follows whatever the default branch is.
    let branch: string | undefined
    if (parsed.branchPath) {
      const info = await repoBranches(repo)
      if (info) {
        const picked = pickBranch(parsed.branchPath, info.heads)
        if (!picked) return { success: false, error: `Branch "${parsed.branchPath}" was not found in ${repo}.` }
        if (picked !== info.defaultBranch) branch = picked
      } else {
        // git is missing or the remote did not answer: GitHub's API can still
        // tell the default branch.
        try {
          const meta = await fetchJson(`https://api.github.com/repos/${repo}`) as { default_branch?: string }
          if (parsed.branchPath !== meta.default_branch) branch = parsed.branchPath
        } catch (err) {
          return { success: false, error: `Could not check the branch: ${String((err as Error).message || err)}` }
        }
      }
    }
    const s = await loadSettings()
    const sameRepo = s.trackedBackends.filter(t => t.repo.toLowerCase() === repo.toLowerCase())
    if (sameRepo.length > 0) {
      // An entry with no branch follows the default one, which a card or a link can also name.
      const defaultBranch = (await repoBranches(repo))?.defaultBranch ?? ''
      const followed = (b?: string) => b ?? defaultBranch
      const dup = sameRepo.find(t => followed(t.branch) === followed(branch))
      if (dup) return { success: false, error: dup.fromCard ? `Already tracked by the engine card "${dup.name}"` : 'Already tracked' }
    }
    const taken = new Set(s.trackedBackends.map(t => t.folderName.toLowerCase()))
    const folderName = backendFolderNameFor(repo, taken, branch)
    const id = folderName.replace(/@/g, '-') + '-' + Date.now().toString(36)
    // The engine is the one named in the dialog, else the engine card whose
    // repository this is, else one recognised by the repo's files (Strata) or by
    // being a fork of a card's repository.
    // An engine without a card could never be installed or started, and an entry for it would
    // only litter the tracker and the engines folder, so a repository nothing recognises is refused.
    if (manualEngine && !cardsForEngines().some(c => c.id === manualEngine)) {
      return { success: false, error: `No engine card supports "${manualEngine}", so it cannot be tracked. Add an engine card for it first (Settings > Engines > Engine Cards).` }
    }
    const cardOfRepo = activeEngineCards().find(c => c.source?.repo.toLowerCase() === repo.toLowerCase())
    const probed = manualEngine || cardOfRepo ? null : await probeRepoEngine(repo, branch, cardsForEngines())
    const forkOf = manualEngine || cardOfRepo || probed ? undefined : await cardOfForkParent(repo)
    const found = manualEngine ?? cardOfRepo?.id ?? probed?.engine ?? forkOf?.id
    if (!found) {
      return { success: false, error: `${repo} was not recognised: none of the engine cards (llama.cpp, Strata, your own) finds the files it identifies its engine by there, and it is not a GitHub fork of an engine that has a card. Only engines that have a card can be tracked. If it is a new engine, add a card for it first.` }
    }
    const engine: EngineId = engineOf(found)
    const displayName = trackedDisplayName(cardOfRepo?.label ?? (repo.split('/').pop() || repo), branch)
    const tracked: TrackedBackend = { id, repo, name: displayName, folderName, isDefault: false }
    if (branch) tracked.branch = branch
    if (engine !== 'llama.cpp') { tracked.engine = engine; tracked.kind = 'git' }
    // A branch of a built-in fork keeps that fork's parameter overrides.
    const builtIn = builtinForkCards().find(f => f.source.repo.toLowerCase() === repo.toLowerCase())
    if (builtIn?.defaultOptions) tracked.defaultOptions = builtIn.defaultOptions
    if (builtIn?.params) tracked.extraCommands = builtIn.params.categories
    s.trackedBackends.push(tracked)
    await saveSettings(s)
    return { success: true, tracked }
  }
  // The engine card a repository is a GitHub fork of, when it is one.
  async function cardOfForkParent(repo: string): Promise<EngineCard | undefined> {
    try {
      const meta = await fetchJson(`https://api.github.com/repos/${repo}`) as { parent?: { full_name?: string }; source?: { full_name?: string } }
      const origins = [meta.parent?.full_name, meta.source?.full_name].filter((x): x is string => !!x).map(x => x.toLowerCase())
      return activeEngineCards().find(c => c.source && origins.includes(c.source.repo.toLowerCase()))
    } catch {
      return undefined
    }
  }
  // Takes an entry out of the Engine Tracker; its files are not touched.
  async function removeTrackerEntry(trackedId: string): Promise<{ success: true; tracked: TrackedBackend } | { success: false; error: string }> {
    const s = await loadSettings()
    const t = s.trackedBackends.find(x => x.id === trackedId)
    if (t?.fromCard) return { success: false, error: 'This entry comes from an engine card. Remove the card to remove it.' }
    if (!t) return { success: false, error: 'Not found' }
    if (t.isDefault) return { success: false, error: 'Built-in backends cannot be removed' }
    s.trackedBackends = s.trackedBackends.filter(x => x.id !== trackedId)
    if (s.engineInstallModes) delete s.engineInstallModes[trackedId]
    if (s.engineLatest) delete s.engineLatest[t.folderName]
    await saveSettings(s)
    return { success: true, tracked: t }
  }
  // Deletes what the app installed for an entry, unless a model is running from it.
  async function removeEngineFilesChecked(t: TrackedBackend): Promise<{ success: boolean; error?: string; removed: number; kept: number; failed: string[] }> {
    const running = (await listBackendsImpl()).find(b => b.backendKey === t.folderName && b.tracked && isEngineRunningFrom(b.path))
    if (running) return { success: false, error: `A model is running from ${running.displayName}. Stop it first.`, removed: 0, kept: 0, failed: [] }
    const files = await removeTrackedEngineFiles(t)
    if (files.removed.length) BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
    return { success: files.failed.length === 0, removed: files.removed.length, kept: files.kept.length, failed: files.failed, ...(files.failed.length ? { error: `Could not delete: ${files.failed.join(', ')}` } : {}) }
  }
  ipcMain.handle('remove-tracked-backend', async (_e, trackedId: string) => {
    const r = await removeTrackerEntry(trackedId)
    if (!r.success) return r
    // Settings > Engines: the files the app installed go with the entry (on by default).
    const files = ((await loadSettings()).engineCleanup ?? DEFAULT_ENGINE_CLEANUP).removeFilesWithTracker ? await removeEngineFilesChecked(r.tracked) : null
    return { success: true, ...(files ? { removedFiles: files.removed, keptFiles: files.kept, failedFiles: files.failed } : {}) }
  })

  // ----- Backends: commands schema (per fork) -----
  // Rewritten (simplified, no back-compat concerns): the previous
  // "persist once, heal/version-sync on read" design kept reintroducing the
  // exact class of bug it was meant to fix — a backend's own option
  // overrides (TurboQuant's cache-type-k/v values) kept getting silently
  // reset back to the generic ones because the sync/heal logic compared
  // against the wrong baseline. Simplify entirely: every call recomputes the
  // built-in commands FRESH from the base schema + this backend's own
  // defaultOptions — always, unconditionally, no caching, no version flags,
  // no staleness possible. The only thing ever read from the persisted file
  // is genuinely CUSTOM commands the user added via the Commands Editor
  // (i.e. an arg that isn't a built-in one at all) — those are merged in on
  // top and preserved; anything matching a built-in arg is always overridden
  // by the fresh computation, full stop.
  // engineHint covers a repo folder with no tracker entry (e.g. a clone
  // placed by hand), whose engine cannot be read from settings.
  async function getCommandsImpl(backendKey: string, engineHint?: string): Promise<CommandsSchema | null> {
    // A card is the only source of its parameters; nothing is saved beside it.
    if (engineHint && engineCardOf(engineHint)) return loadEngineCommandsSchema(engineHint)
    if (!backendKey) return loadEngineCommandsSchema(engineOf(engineHint))
    const s = await loadSettings()
    const tracked = s.trackedBackends.find(t => t.folderName === backendKey || t.id === backendKey)
    const fresh = tracked ? buildTrackedCommandsSchema(tracked) : loadEngineCommandsSchema(engineOf(engineHint))
    if (!fresh) return null
    const knownArgs = new Set<string>()
    for (const cat of fresh.categories) for (const cmd of cat.commands) knownArgs.add(cmd.arg)
    const commandsPath = join(BACKEND_DIR, backendKey, 'commands.json')
    if (existsSync(commandsPath)) {
      try {
        const persisted = JSON.parse(readFileSync(commandsPath, 'utf-8')) as CommandsSchema
        for (const cat of persisted.categories) {
          for (const cmd of cat.commands) {
            if (knownArgs.has(cmd.arg)) continue  // built-in: always the fresh definition wins
            let targetCat = fresh.categories.find(c => c.name === cat.name)
            if (!targetCat) {
              targetCat = { name: cat.name, icon: cat.icon, commands: [] }
              fresh.categories.push(targetCat)
            }
            targetCat.commands.push(cmd)
          }
        }
      } catch {}
    }
    // Always write the resolved result back, so the Commands Editor (which
    // reads/writes this same file) is looking at exactly what get-commands
    // just returned, and any genuinely-custom commands survive being
    // round-tripped through this merge.
    try {
      mkdirSync(join(BACKEND_DIR, backendKey), { recursive: true })
      writeFileSync(commandsPath, JSON.stringify(fresh, null, 2))
    } catch {}
    return fresh
  }
  ipcMain.handle('get-commands', async (_e, backendKey: string, engine?: string) => getCommandsImpl(backendKey, engine))
  ipcMain.handle('save-backend-commands', async (_e, backendKey: string, schema: unknown) => {
    try {
      const dir = join(BACKEND_DIR, backendKey)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'commands.json'), JSON.stringify(schema, null, 2))
      return { success: true }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  })

  // ----- Templates -----
  // The port a Template actually serves on: the global Base URL Override's
  // port when the override is enabled and this Template hasn't opted out via
  // __ignoreBaseUrlOverride, else the Template's own serverPort. Mirrors the
  // resolution in runModelImpl/ModelCard.tsx exactly -- "same port" for the
  // one-Main-Template-per-port invariant below means the same thing it means
  // when the server actually launches.
  function effectiveTemplatePort(template: Record<string, any>, baseUrlOverride: BaseUrlOverride | undefined): number {
    const ignore = template?.args?.['__ignoreBaseUrlOverride'] === true
    if (!ignore && baseUrlOverride?.enabled) return baseUrlOverride.port || 1234
    return Number(template?.serverPort) || 8080
  }
  function listTemplatesImpl(): Record<string, any>[] {
    if (!existsSync(TEMPLATES_DIR)) return []
    const list = readdirSync(TEMPLATES_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try {
          const template = JSON.parse(readFileSync(join(TEMPLATES_DIR, f), 'utf-8')) as Record<string, any>
          // Heal-on-read migrations: only touch templates that still have
          // stale keys, and persist the result so each only runs once per
          // template.
          if (template.args && typeof template.args === 'object') {
            const r1 = migrateLoadModeArgs(template.args)
            const r2 = migrateCtxSizeDftArgs(r1.args)
            if (r1.changed || r2.changed) {
              template.args = r2.args
              try { writeFileSyncAtomic(join(TEMPLATES_DIR, f), JSON.stringify(template, null, 2)) } catch {}
            }
          }
          return { ...forThisMachine(template), _file: f }
        }
        catch { return null }
      })
      .filter(Boolean) as Record<string, any>[]
    // Every template needs a persisted `order` for drag-reorder to survive a
    // restart. One predating the field (or freshly imported) is appended
    // after the current highest order, in this directory listing's own
    // order, and the assignment is healed back to disk once so re-reading
    // the same template doesn't reassign it a different slot next time.
    let nextOrder = list.reduce((max, t) => typeof t.order === 'number' && t.order > max ? t.order : max, -1) + 1
    for (const t of list) {
      if (typeof t.order !== 'number') {
        t.order = nextOrder++
        try {
          const file = join(TEMPLATES_DIR, t._file)
          writeFileSyncAtomic(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf-8')), order: t.order }, null, 2))
        } catch {}
      }
    }
    list.sort((a, b) => a.order - b.order)
    return list
  }
  ipcMain.handle('list-templates', () => listTemplatesImpl())
  // Persists a full drag-reorder in one pass: `orderedIds` is every
  // Template's id in its new display order. Assigning fresh sequential
  // `order` values (rather than diffing against the old ones) keeps the
  // field dense and avoids the two-templates-tie case a naive swap could
  // leave behind.
  function reorderTemplatesImpl(orderedIds: string[]): { success: boolean } {
    orderedIds.forEach((id, index) => {
      const fp = join(TEMPLATES_DIR, `${id}.json`)
      if (!existsSync(fp)) return
      try {
        const template = JSON.parse(readFileSync(fp, 'utf-8'))
        if (template.order === index) return
        template.order = index
        writeFileSyncAtomic(fp, JSON.stringify(template, null, 2))
      } catch {}
    })
    return { success: true }
  }
  ipcMain.handle('reorder-templates', (_e, orderedIds: string[]) => reorderTemplatesImpl(orderedIds))
  // Folders live outside TEMPLATES_DIR, which holds one Template per file.
  const FOLDERS_FILE = join(DATA_ROOT, 'template-folders.json')
  ipcMain.handle('list-template-folders', () => {
    try {
      const raw = JSON.parse(readFileSync(FOLDERS_FILE, 'utf-8'))
      return Array.isArray(raw) ? raw.filter(f => f && typeof f.id === 'string' && typeof f.name === 'string') : []
    } catch { return [] }
  })
  ipcMain.handle('save-template-folders', (_e, folders: unknown) => {
    if (!Array.isArray(folders)) return { success: false }
    writeFileSyncAtomic(FOLDERS_FILE, JSON.stringify(folders, null, 2))
    return { success: true }
  })
  // Sets only the folder of each Template file, then announces one change.
  ipcMain.handle('move-templates', (_e, ids: string[], folderId: string | null) => {
    for (const id of ids) {
      const fp = join(TEMPLATES_DIR, `${id}.json`)
      if (!isSafePath(TEMPLATES_DIR, fp) || !existsSync(fp)) continue
      try {
        const template = JSON.parse(readFileSync(fp, 'utf-8'))
        template.folderId = folderId
        writeFileSyncAtomic(fp, JSON.stringify(template, null, 2))
      } catch {}
    }
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('templates-changed')
    })
    return { success: true }
  })
  ipcMain.handle('get-launch-command', async (_e, id: string) => {
    try { return { command: await launchCommandForId(id) } }
    catch (err: any) { return { error: err?.message || String(err) } }
  })
  async function saveTemplateImpl(template: Record<string, unknown>): Promise<{ success: true; id: string }> {
    const id = (template.id as string) || Date.now().toString()
    const fp = join(TEMPLATES_DIR, `${id}.json`)
    const settings = await loadSettings()
    let oldRaw: Record<string, any> | null = null
    if (existsSync(fp)) {
      try { oldRaw = JSON.parse(readFileSync(fp, 'utf-8')) } catch { oldRaw = null }
    }
    const finalTemplate: Record<string, any> = { ...template, id }
    const wasMain = oldRaw?.mainForPort === true
    const isMain = finalTemplate.mainForPort === true
    // Enforce "at most one Main Template per port". Which template gives up
    // its star depends on WHY the conflict is happening:
    //   - A fresh star (wasMain false -> true) is an explicit user action and
    //     always wins, dethroning whichever other template currently holds
    //     that port.
    //   - A Template that was ALREADY main and only had its (effective) port
    //     change underneath it is not an explicit star action -- if that
    //     move lands it on a port someone else already holds, it loses its
    //     own star instead, leaving the existing holder untouched.
    if (isMain) {
      const newPort = effectiveTemplatePort(finalTemplate, settings.baseUrlOverride)
      const oldPort = oldRaw ? effectiveTemplatePort(oldRaw, settings.baseUrlOverride) : null
      const portChanged = wasMain && oldPort !== newPort
      if (!wasMain) {
        finalTemplate.mainStarredAt = Date.now()
      }
      if (!wasMain || portChanged) {
        let others: string[] = []
        try { others = readdirSync(TEMPLATES_DIR).filter(f => f.endsWith('.json') && f !== `${id}.json`) } catch {}
        let dethroned = false
        for (const f of others) {
          const otherPath = join(TEMPLATES_DIR, f)
          let other: Record<string, any>
          try { other = JSON.parse(readFileSync(otherPath, 'utf-8')) } catch { continue }
          if (other.mainForPort !== true) continue
          if (effectiveTemplatePort(other, settings.baseUrlOverride) !== newPort) continue
          if (!wasMain) {
            // Fresh star wins: dethrone the incumbent.
            other.mainForPort = false
            delete other.mainStarredAt
            try { writeFileSyncAtomic(otherPath, JSON.stringify(other, null, 2)) } catch {}
          } else {
            // Port drifted into an occupied slot: this template loses its
            // own star instead, preserving the incumbent.
            finalTemplate.mainForPort = false
            delete finalTemplate.mainStarredAt
            dethroned = true
          }
          break
        }
        if (dethroned) { /* handled above */ }
      }
    }
    writeFileSyncAtomic(fp, JSON.stringify(fromThisMachine(finalTemplate, oldRaw), null, 2))
    syncProxy()
    // Broadcast so any window whose Template list didn't originate this
    // write (in particular: MCP/skill-triggered template-create/-duplicate/
    // -edit, which write straight to disk with no renderer round-trip)
    // picks up the change without needing an app restart. Also the only way
    // OTHER cards learn they were just dethroned above.
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('templates-changed')
    })
    return { success: true, id }
  }
  // Reaching this specific IPC channel means the renderer itself initiated
  // the save. Most of the time that's a manual edit through the UI (and per
  // the "MCP-made" tag's own contract, "persists until user edits the
  // Template manually", it should be stripped) — BUT several background
  // effects in CmdParamsEditor.tsx (mmproj/speculation auto-detect, YaRN
  // auto-scale, KV-quant/load-mode backfills, AutoFill "Maximum" sync) also
  // resave through this exact channel purely as a side effect of the
  // component re-rendering, with no actual user action — e.g. just opening
  // an MCP-made template's card in the UI to look at it could silently
  // strip the tag before the user ever touched anything. Those effects tag
  // their own commit as `{ silentSync: true }`; only a save WITHOUT that
  // flag counts as a genuine manual edit.
  ipcMain.handle('save-template', (_e, template: Record<string, unknown>, opts?: { silentSync?: boolean }) => {
    if (!opts?.silentSync && Array.isArray((template as any).tags)) {
      (template as any).tags = (template as any).tags.filter((t: string) => t !== 'MCP-made')
    }
    const saved = saveTemplateImpl(template)
    void sweepAfterPinChange()
    return saved
  })
  // A Template that no longer pins an old engine version frees it for deletion.
  async function sweepAfterPinChange(): Promise<void> {
    try {
      const c = (await loadSettings()).engineCleanup ?? DEFAULT_ENGINE_CLEANUP
      if (!c.keepPinnedVersions || c.keepForManualCleanup) return
      const deleted = await sweepOldEngineVersions()
      if (deleted.length) BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted }) })
    } catch (err) { console.warn('[engines] cleanup after a Template change failed:', err) }
  }
  function deleteTemplateImpl(id: string): { success: boolean; error?: string } {
    const fp = join(TEMPLATES_DIR, `${id}.json`)
    if (!isSafePath(TEMPLATES_DIR, fp)) return { success: false, error: 'Access denied' }
    let gone: Record<string, any> | null = null
    if (existsSync(fp)) {
      try { gone = JSON.parse(readFileSync(fp, 'utf-8')) } catch { gone = null }
      unlinkSync(fp)
      syncProxy()
    }
    if (gone && (gone.engine === 'strata' || gone.engineValues?.strata)) void removeStrataScriptsOf(gone)
    void sweepAfterPinChange()
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('templates-changed')
    })
    return { success: true }
  }
  // The run-<model>.sh/.bat that Strata's setup wrote for a deleted Template; never throws.
  async function removeStrataScriptsOf(deleted: Record<string, any>): Promise<void> {
    try {
      const builds = (await listBackendsImpl()).filter(b => engineOf(b) === 'strata')
      const global = (await loadSettings()).globalEngineBackends?.strata
      const resolve = (ref: StrataRef): string | null => {
        const build = ref.backendKey
          ? resolvePinned('strata', { backendKey: ref.backendKey, backendType: ref.backendType, backendVersion: ref.backendVersion }, builds).build
          : builds.find(b => b.backendKey === global?.backendKey) ?? builds[0]
        return build?.path ?? null
      }
      const remaining: Record<string, any>[] = []
      for (const f of readdirSync(TEMPLATES_DIR).filter(f => f.endsWith('.json'))) {
        try { remaining.push(JSON.parse(readFileSync(join(TEMPLATES_DIR, f), 'utf-8'))) } catch { /* unreadable: not counted */ }
      }
      const tagsOf = (clone: string) => {
        let setupText: string | null = null
        try { setupText = readFileSync(join(strataSourceDir(clone), 'setup.py'), 'utf8') } catch { /* no tags */ }
        return parseFamilyTags(setupText, strataModuleReader(clone))
      }
      removeStrataRunScripts({ deleted, remaining, resolve, tagsOf })
    } catch { /* leftover scripts are harmless */ }
  }
  ipcMain.handle('delete-template', (_e, id: string) => deleteTemplateImpl(id))
  ipcMain.handle('import-template', async () => {
    const r = await dialog.showOpenDialog({ title: 'Import Template', filters: [{ name: 'JSON Template', extensions: ['json'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths.length) return null
    const data = JSON.parse(readFileSync(r.filePaths[0], 'utf-8'))
    const id = Date.now().toString(); data.id = id
    // An imported file may carry a stale mainForPort from wherever it was
    // exported -- importing it should never silently dethrone an unrelated
    // Template already main for that port on this machine.
    delete data.mainForPort
    delete data.mainStarredAt
    delete data.folderId
    delete data.hosts
    // Apply the same '--mmap'/'--mlock' → '--load-mode' migration as
    // list-templates, so an imported template (possibly exported from an
    // older version of the app) is normalized immediately rather than
    // waiting for the next list-templates read to heal it.
    if (data.args && typeof data.args === 'object') {
      data.args = migrateCtxSizeDftArgs(migrateLoadModeArgs(data.args).args).args
    }
    writeFileSyncAtomic(join(TEMPLATES_DIR, `${id}.json`), JSON.stringify(data, null, 2))
    syncProxy()
    return data
  })
  ipcMain.handle('export-template', async (_e, template: Record<string, unknown>) => {
    const r = await dialog.showSaveDialog({ title: 'Export Template', defaultPath: `${template.name ?? 'template'}.json`, filters: [{ name: 'JSON Template', extensions: ['json'] }] })
    if (r.canceled || !r.filePath) return { success: false }
    writeFileSync(r.filePath, JSON.stringify({ ...template, hosts: undefined }, null, 2)); return { success: true }
  })

  // A benchmark's Markdown, saved where the person chooses. The saved FILE is also put on the clipboard,
  // so Ctrl+V in a file manager or a chat pastes it.
  ipcMain.handle('save-benchmark-markdown', async (_e, markdown: unknown, fileName: unknown) => {
    if (typeof markdown !== 'string' || markdown.trim() === '') return { success: false, error: 'There is nothing to save.' }
    const name = (typeof fileName === 'string' && fileName.trim() ? fileName : 'benchmark.md').replace(/[\\/]/g, '-')
    const win = BrowserWindow.getFocusedWindow()
    const opts = { title: 'Save benchmark', defaultPath: name, filters: [{ name: 'Markdown', extensions: ['md'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { success: false, cancelled: true }
    try {
      await fsPromises.writeFile(r.filePath, markdown, 'utf8')
    } catch (err) {
      return { success: false, error: `Could not write the file: ${(err as Error).message}` }
    }
    const copied = await copyFileToClipboard(r.filePath, clipboard, entries => new ClipboardItem(entries))
    return { success: true, path: r.filePath, copied: copied.ok, copyError: copied.error }
  })

  // ----- File pickers -----
  ipcMain.handle('pick-model-file', async () => {
    const r = await dialog.showOpenDialog({ title: 'Select Model File', filters: [{ name: 'GGUF / GGML / Strata / Basalt / Radiance Models', extensions: ['gguf', 'bin', 'ggml', 'strata', 'basalt', 'rad'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths.length) return null
    return { name: basename(r.filePaths[0]), path: r.filePaths[0] }
  })
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog({ title: 'Select Folder', properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
  })
  ipcMain.handle('pick-any-file', async () => {
    const r = await dialog.showOpenDialog({ title: 'Select File', properties: ['openFile'] })
    if (r.canceled || !r.filePaths.length) return null
    return r.filePaths[0]
  })
  // A small text file the user pointed at (a chat template), for the preview next to its path.
  // Devices a llama.cpp build can use, from `llama-server --list-devices`.
  // Cached per executable (and its mtime, so an update or rebuild refreshes it)
  // for every Template that uses the build. A failed run is not cached.
  const deviceListCache = new Map<string, Promise<{ name: string; description: string }[]>>()
  ipcMain.handle('list-llama-devices', async (_e, backendPath: string, exe: string): Promise<{ name: string; description: string }[]> => {
    try {
      const exePath = join(String(backendPath), String(exe))
      const s = await loadSettings()
      if (![BACKEND_DIR, ...s.externalBackendFolders].some(b => isSafePath(b, exePath)) || !existsSync(exePath)) return []
      const key = `${exePath}|${(await fsPromises.stat(exePath)).mtimeMs}`
      let job = deviceListCache.get(key)
      if (!job) {
        job = runToolArgs(exePath, ['--list-devices']).then(r => {
          const out: { name: string; description: string }[] = []
          // Lines look like "  CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB, 23000 MiB free)".
          for (const line of `${r.stdout}\n${r.stderr}`.split(/\r?\n/)) {
            const m = /^\s+([A-Za-z][A-Za-z0-9_-]*\d+):\s+(.+?)\s*$/.exec(line)
            if (m && !/^CPU/i.test(m[1]) && !out.some(d => d.name === m[1])) out.push({ name: m[1], description: m[2] })
          }
          if (out.length === 0) deviceListCache.delete(key)
          return out
        })
        deviceListCache.set(key, job)
      }
      return await job
    } catch { return [] }
  })
  // What an installed engine says about itself through its card's launch.probe (the architectures an Ares build runs).
  // Answered from the build's own file, so another build of the same engine can answer differently.
  ipcMain.handle('get-engine-facts', async (_e, engineId: string, backendPath: string, exe: string): Promise<EngineFacts> => {
    const none: EngineFacts = { architectures: null }
    try {
      const card = engineDef(String(engineId)).card
      if (!card?.launch.probe) return none
      const exePath = join(String(backendPath), String(exe))
      const s = await loadSettings()
      if (![BACKEND_DIR, ...s.externalBackendFolders].some(b => isSafePath(b, exePath)) || !existsSync(exePath)) return none
      // An engine built with an SDK needs its libraries to start, as for a launch.
      const runtimeEnv = await cardRuntimeEnv(card)
      return await probeEngine(exePath, card.launch.probe, { ...process.env, ...runtimeEnv })
    } catch { return none }
  })
  ipcMain.handle('read-text-file', async (_e, filePath: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
    try {
      if (typeof filePath !== 'string' || !isAbsolute(filePath)) return { ok: false, error: 'Use the full path of the file.' }
      const st = await fsPromises.stat(filePath)
      if (!st.isFile()) return { ok: false, error: 'That is not a file.' }
      if (st.size > 1024 * 1024) return { ok: false, error: 'The file is larger than 1 MB, too big for a chat template.' }
      const buf = await fsPromises.readFile(filePath)
      if (buf.includes(0)) return { ok: false, error: 'The file is not text.' }
      return { ok: true, text: buf.toString('utf-8') }
    } catch (err) {
      return { ok: false, error: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'File not found.' : `Cannot read the file: ${(err as Error).message}` }
    }
  })

  // ----- Run model -----
  // What a card's expressions see at launch: the same hardware and model
  // figures the editor shows, and the override values that apply to the engine.
  async function buildLaunchCardContext(card: EngineCard, o: { modelPath: string; name: string; port: number; args: Record<string, unknown>; host?: string; apiKey?: string; settings: AppSettings }): Promise<{ ctx: CardContext; overrideArgs: Record<string, unknown> }> {
    const [ram, vram, cpu] = await Promise.all([getSystemRamImpl().catch(() => null), getVramInfoImpl().catch(() => null), getCpuInfoImpl().catch(() => null)])
    let meta: any = null
    if (o.modelPath) { try { meta = await getGgufMetadataImpl(o.modelPath) } catch { /* the model reads as unknown */ } }
    const fieldValues = o.settings.engineOverrides?.[card.id] ?? {}
    const ctx: CardContext = {
      ...emptyCardContext(process.platform),
      system: buildSystemContext(process.platform, reservedSystemRam(ram, o.settings.modelDefaults?.guardrailFreeGB), vram as any, cpu),
      model: buildModelContext(o.modelPath, meta),
      args: o.args,
      overrides: { port: o.port, host: o.host ?? null, apiKeySet: !!o.apiKey, engine: fieldValues, defaultContext: defaultContextFor(o.settings.modelDefaults, !!meta?.isMoe || (meta?.expertCount || 0) > 0, meta?.contextLength), autoVision: o.settings.modelDefaults?.autoEnableMmproj !== false },
      template: { name: o.name, port: o.port }
    }
    const globals = globalOverrideValues(o.settings.modelDefaults, !!meta?.isMoe || (meta?.expertCount || 0) > 0, cpu)
    return { ctx, overrideArgs: overrideArgsFor(card, fieldValues, globals, ctx) }
  }

  type RunOptions = { id: string; name: string; backendPath: string; exe: string; args: string[]; openBrowser: boolean; port: number; ignoreBaseUrlOverride?: boolean; skipCheckpoint?: boolean; checkpointMode?: CheckpointMode; engine?: EngineId; modelPath?: string; cardArgs?: Record<string, unknown>; byQueue?: boolean }

  // One start at a time per port: two could both find it free.
  const portStarts = new Map<number, Promise<void>>()
  async function runModelImpl(opts: RunOptions) {
    const port = (opts.ignoreBaseUrlOverride ? null : await getOverridePort()) ?? (opts.port || 8080)
    while (portStarts.has(port)) await portStarts.get(port)
    let finished!: () => void
    portStarts.set(port, new Promise<void>(r => { finished = r }))
    try { return await launchModel(opts) }
    finally {
      portStarts.delete(port)
      finished()
      syncProxy()
    }
  }

  async function launchModel(opts: RunOptions) {
    const engineId = engineOf(opts.engine)
    const isStrata = engineId === 'strata'
    const isLlama = engineId === 'llama.cpp'
    const card = isBuiltinEngine(engineId) ? null : engineCardOf(engineId)
    const checkpointCard = isStrata ? nativeCardOf('strata') : card
    const builtinCheckpointMode = opts.checkpointMode ?? (opts.cardArgs?.['__checkpointMode'] as CheckpointMode | undefined)
    const chatTemplate: ChatTemplateContext | undefined = opts.cardArgs ? {
      id: opts.id,
      name: opts.name,
      engineChatUi: opts.cardArgs[ENGINE_CHAT_UI_KEY] === true,
      ignoreBaseUrlOverride: opts.cardArgs['__ignoreBaseUrlOverride'] === true
    } : undefined
    if (!isBuiltinEngine(engineId) && !card) {
      return { success: false, error: `The engine card "${engineId}" is not loaded. Add its card in Settings > Engines > Engine Cards or pick another engine in the Template.` }
    }
    if (runningProcesses.has(opts.id)) return { success: false, error: 'Already running' }
    // If base URL override is enabled, use the override port, ignoring
    // the template's original Server Port completely. A template with its
    // own "Ignore Base URL Override" flag set opts out of this entirely,
    // the same way __ignoreCtxOverride opts a template out of the global
    // AutoFit floor.
    let port = opts.port || 8080
    const overridePort = opts.ignoreBaseUrlOverride ? null : await getOverridePort()
    if (overridePort !== null) {
      port = overridePort
    }
    const finalPort = port
    let finalArgs = [...opts.args]
    const inUse = { success: false, error: `Port ${port} is already in use. Stop the other model or change the port.` }
    // An engine serving TLS listens on the port itself.
    const tls = [...opts.args, ...customArgsLaunchTokens(opts.cardArgs?.[CUSTOM_ARGS_KEY])].some(a => a.startsWith('--ssl-')) || !!opts.cardArgs?.['--ssl-cert-file']
    const proxied = !tls && !!reverseProxy && (await loadSettings()).reverseProxy !== false
    // Behind the proxy each engine has a port of its own, so the queue may load several on one. A start by
    // hand keeps one model to a port: the queue's make way for it, another started by hand does not.
    if (!opts.byQueue) {
      if ([...runningProcesses.values()].some(r => r.port === port && !r.byQueue)) return inUse
      await reverseProxy?.queue.vacate(port)
    }
    if (!proxied && runningOnPort(port)) return inUse
    let enginePort = port
    if (proxied) {
      const hosts = (await proxyTemplates()).filter(t => t.port === port).map(t => t.host)
      if (await reverseProxy!.claim(port, hosts.find(h => h !== '127.0.0.1') ?? '127.0.0.1')) return inUse
      let preferred = gatewayPortFor(port, 10000)
      while ([...runningProcesses.values()].some(r => r.enginePort === preferred)) preferred++
      enginePort = await freePort(preferred, '127.0.0.1')
    } else {
      await reverseProxy?.release(port)
      // A busy port means another process holds it; it is not moved to another one.
      if (!(await isPortAvailable(port))) return inUse
    }
    // ALWAYS update the --port argument in finalArgs to match the resolved
    // port (which may be the override port), regardless of whether that
    // port needed conflict resolution below — otherwise the server can
    // start on the original port from args instead of the resolved one.
    if (!card) {
      const portIdx = finalArgs.indexOf('--port')
      if (portIdx !== -1 && portIdx + 1 < finalArgs.length) {
        finalArgs[portIdx + 1] = String(enginePort)
      } else {
        const shortPortIdx = finalArgs.indexOf('-p')
        if (shortPortIdx !== -1 && shortPortIdx + 1 < finalArgs.length) {
          finalArgs[shortPortIdx + 1] = String(enginePort)
        } else {
          finalArgs.push('--port', String(enginePort))
        }
      }
    }
    // Ensure --ctx-size is passed so the server uses the model's
    // real context (not the 4096 default). The renderer (ModelCard) is now the
    // source of truth for the EFFECTIVE context — it computes it from the
    // per-preset "Ignore Minimum Auto Fit Context length Override" flag + the global Minimum
    // AutoFit override + the preset's own --ctx-size, and forces --ctx-size to
    // that value. The main process therefore does NOT re-apply the global
    // override (doing so would break the per-preset ignore flag). It only
    // ensures --ctx-size is present (0 = native) when the renderer didn't set
    // one (e.g. MoE Auto mode passes --fit and leaves ctx to llama-server).
    if (isLlama) {
      const hasFit = finalArgs.includes('--fit') || finalArgs.includes('-fit')
      if (!hasFit) {
        const idx = finalArgs.indexOf('--ctx-size')
        const sIdx = finalArgs.indexOf('-c')
        if (idx === -1 && sIdx === -1) finalArgs.push('--ctx-size', '0')
      }
    }
    // Force-enable llama-server's --metrics endpoint so performance data can
    // be polled, regardless of whether the user has it in their own template
    // args. Doesn't change behavior other than exposing the /metrics
    // endpoint — safe to always add.
    if (isLlama && !finalArgs.includes('--metrics')) finalArgs.push('--metrics')
    // The server answers to the Template's name, so a coding harness (see
    // harnesses.ts) and the MCP tools address the same id. An explicit --alias
    // in the Template wins.
    if (isLlama && opts.name && !finalArgs.includes('--alias') && !finalArgs.includes('-a')) finalArgs.push('--alias', opts.name)
    // llama.cpp takes --slot-save-path on its command line. Strata takes the
    // same folder as slot_save_path in its run config, because setup.py does
    // not accept server-only flags. Skipped for benchmark-driven starts so a
    // fresh-slot measurement is never contaminated by a leftover checkpoint.
    let kvCheckpointsEnabled = false
    if (!opts.skipCheckpoint && (isLlama || isStrata)) {
      const kvSettings = await loadSettings()
      kvCheckpointsEnabled = resolveCheckpointEnabled(!!kvSettings.kvCacheCheckpoints?.enabled, builtinCheckpointMode)
      const saveArg = isStrata ? checkpointCard?.checkpoints?.enable?.arg : '--slot-save-path'
      if (!isStrata && kvCheckpointsEnabled && saveArg && !finalArgs.includes(saveArg)) {
        finalArgs.push(saveArg, await resolveCheckpointFolder())
      }
    }
    let cardEnvVars: Record<string, string> = {}
    let checkpointFile: string | undefined
    let checkpointDirectory: string | undefined
    if (card) {
      // The card says where the port, host and key go, so the argument list
      // is built here, once the resolved port and the overrides are known.
      const cs = await loadSettings()
      const ovr = opts.ignoreBaseUrlOverride ? undefined : cs.baseUrlOverride
      // Starts that do not come from the editor (MCP tools) pass no args, so
      // the saved Template is read.
      let cardArgs = opts.cardArgs
      if (!cardArgs) {
        try { cardArgs = forThisMachine(JSON.parse(readFileSync(join(TEMPLATES_DIR, `${opts.id}.json`), 'utf-8'))).args } catch { /* no saved Template */ }
      }
      // Behind the reverse proxy only the proxy is reached from outside.
      const host = proxied ? '127.0.0.1' : ovr?.enabled && ovr.serveOnLocalNetwork ? '0.0.0.0' : undefined
      const apiKey = ovr?.enabled && ovr.apiKeyEnabled && ovr.apiKey ? ovr.apiKey : undefined
      const launchCtx = await buildLaunchCardContext(card, { modelPath: opts.modelPath ?? '', name: opts.name, port: enginePort, args: cardArgs ?? {}, host, apiKey, settings: cs })
      const input = {
        modelPath: opts.modelPath ?? '',
        port: enginePort,
        host,
        apiKey,
        engineDir: opts.backendPath,
        args: cardArgs ?? {},
        context: launchCtx.ctx,
        overrideArgs: launchCtx.overrideArgs
      }
      const checkpointMode = opts.checkpointMode ?? (input.args['__checkpointMode'] as CheckpointMode | undefined)
      const autoArgs = await cardAutoArgs(card, { modelPath: input.modelPath, templateName: opts.name, checkpointMode, args: input.args }, opts.skipCheckpoint)
      const built = buildCardArgv(card, { ...input, autoArgs })
      if ('error' in built) return { success: false, error: built.error }
      finalArgs = built.argv
      // An engine run with SDKs finds their libraries (the app's own SDKs, else the system ones).
      cardEnvVars = { ...(await cardRuntimeEnv(card)), ...cardEnv(card, input) }
      // The engine needs to know where to keep checkpoints, when it has a flag for it.
      const saveArg = card.checkpoints?.automatic ? card.checkpoints.enable?.arg : undefined
      if (saveArg) {
        // The file or directory the engine was started with, the app's or the Template's own.
        const at = finalArgs.indexOf(saveArg)
        const value = at >= 0 ? finalArgs[at + 1] : undefined
        if (card.checkpoints?.enable?.directory) checkpointDirectory = value
        else checkpointFile = value
      } else if (!opts.skipCheckpoint && card.checkpoints && resolveCheckpointEnabled(!!cs.kvCacheCheckpoints?.enabled, checkpointMode)) {
        kvCheckpointsEnabled = true
        const flag = card.checkpoints.enable
        if (flag && !finalArgs.includes(flag.arg)) finalArgs.push(flag.arg, (flag.value ?? '{checkpointDir}').replace('{checkpointDir}', await resolveCheckpointFolder()))
      }
    }
    // Apply "Serve on local network" (--host 0.0.0.0) and
    // "API Key" (--api-key <key>) from the Base URL Override settings.
    // Skipped entirely when this template ignores the Base URL Override,
    // same scope as the port substitution above.
    if (!opts.ignoreBaseUrlOverride && !card) {
      const s2 = await loadSettings()
      const ovr = s2.baseUrlOverride
      if (ovr?.enabled && ovr.serveOnLocalNetwork && !proxied) {
        const hostIdx = finalArgs.indexOf('--host')
        if (hostIdx !== -1 && hostIdx + 1 < finalArgs.length) {
          finalArgs[hostIdx + 1] = '0.0.0.0'
        } else {
          const shortHostIdx = finalArgs.indexOf('-h')
          if (shortHostIdx !== -1 && shortHostIdx + 1 < finalArgs.length) {
            finalArgs[shortHostIdx + 1] = '0.0.0.0'
          } else {
            finalArgs.push('--host', '0.0.0.0')
          }
        }
      }
      if (ovr?.enabled && ovr.apiKeyEnabled && ovr.apiKey) {
        const keyIdx = finalArgs.indexOf('--api-key')
        if (keyIdx !== -1 && keyIdx + 1 < finalArgs.length) {
          finalArgs[keyIdx + 1] = ovr.apiKey
        } else {
          finalArgs.push('--api-key', ovr.apiKey)
        }
      }
    }

    if (proxied && !card) {
      const at = finalArgs.indexOf('--host')
      if (at !== -1 && at + 1 < finalArgs.length) finalArgs[at + 1] = '127.0.0.1'
      else finalArgs.push('--host', '127.0.0.1')
    }

    const exePath = join(opts.backendPath, opts.exe)
    // Safety: exe must live inside BACKEND_DIR or an external backend folder.
    const s = await loadSettings()
    const allowedRoots = [BACKEND_DIR, ...s.externalBackendFolders]
    if (!allowedRoots.some(b => isSafePath(b, exePath))) return { success: false, error: 'Access denied' }
    if (!existsSync(exePath)) return { success: false, error: `Executable not found: ${exePath}` }
    try {
      // Emit a launch event with the effective runtime params so
      // the user can see exactly what is being passed to llama.cpp.
      serverReadyFlags.delete(opts.id)
      modelLoadingFlags.delete(opts.id)
      const behind = proxied ? ` (reverse proxy, engine on ${enginePort})` : ''
      if (!isLlama) {
        emitAppLog(opts.id, opts.name, `Launching "${opts.name}" - engine=${engineDef(engineId).label} - port=${finalPort}${overridePort !== null ? ' (override)' : ''}${behind}`)
      } else {
        const ctxArgIdx = finalArgs.indexOf('--ctx-size')
        const ctxArgShortIdx = finalArgs.indexOf('-c')
        const ctxArgPos = ctxArgIdx !== -1 ? ctxArgIdx : ctxArgShortIdx
        let ctxValStr = '0 (native)'
        if (ctxArgPos !== -1 && ctxArgPos + 1 < finalArgs.length) {
          const v = finalArgs[ctxArgPos + 1]
          ctxValStr = v === '0' ? '0 (native)' : String(v)
        }
        const nglIdx = finalArgs.indexOf('--gpu-layers')
        const nglShortIdx = finalArgs.indexOf('-ngl')
        const nglPos = nglIdx !== -1 ? nglIdx : nglShortIdx
        const nglVal = nglPos !== -1 && nglPos + 1 < finalArgs.length ? finalArgs[nglPos + 1] : 'auto'
        const overrideActive = overridePort !== null
        const parts = [
          `Launching "${opts.name}"`,
          `backend=${opts.exe}`,
          `port=${finalPort}${overrideActive ? ' (override)' : ''}${behind}`,
          `ctx-size=${ctxValStr}`,
          `gpu-layers=${nglVal}`
        ]
        if (s.modelDefaults?.autoFitEnabled) {
          parts.push(`min-ctx-override=${s.modelDefaults.autoFitContextLength}`)
        }
        emitAppLog(opts.id, opts.name, parts.join(' · '))
      }
      let strataSpawn: ReturnType<typeof buildStrataSpawn> | null = null
      if (isStrata) {
        const s3 = await loadSettings()
        const strataSettings = s3.strata ?? { pullBeforeLaunch: false, parallelOverride: null, data: { ...DEFAULT_STRATA_DATA } }
        const buildingNow = strataBuildsInFlight.get(opts.backendPath)
        if (buildingNow) {
          emitAppLog(opts.id, opts.name, 'Waiting for the engine build after its update to finish ...')
          await buildingNow.catch(() => {})
        }
        // Update the clone first (independent of the tracker's auto-update).
        // A failure never blocks the launch.
        if (strataSettings.pullBeforeLaunch) {
          emitAppLog(opts.id, opts.name, 'Updating Strata (git) ...')
          if (isEngineRunningFrom(opts.backendPath)) {
            // Files under a live server must not change.
            emitAppLog(opts.id, opts.name, 'Update skipped (a Strata model is already running from this install)')
          } else if (!(await gitAvailable())) {
            emitAppLog(opts.id, opts.name, 'Warning: git was not found, launching the installed version')
          } else {
            const up = await updateGitEngineOnce(opts.backendPath)
            emitAppLog(opts.id, opts.name, up.error ? `Warning: update failed, launching the installed version: ${up.error.split('\n')[0]}`
              : up.skipped ? `Update skipped (${up.skipped})` : up.updated ? 'Strata updated' : 'Strata is up to date')
          }
        }
        // <engines folder>/<repo>/<clone> -> <engines folder>
        const data = resolveStrataData(strataSettings.data, dirname(dirname(opts.backendPath)))
        if (!finalArgs.includes('--data-dir')) finalArgs.push('--data-dir', data.dataDir)
        // --drafter is Strata's saved drafting choice; setup only accepts it as dflash2.
        const drafter = splitDrafter(finalArgs)
        finalArgs = drafter.argv
        // Inkling-2-Mini's setup writes the drafting itself and honors --drafter off.
        finalArgs.push(...setupDrafterArgs(finalArgs[finalArgs.indexOf('--family') + 1] ?? '', drafter.mode))
        const valueAfter = (flag: string) => { const i = finalArgs.indexOf(flag); return i !== -1 ? finalArgs[i + 1] ?? '' : '' }
        const family = valueAfter('--family'), model = valueAfter('--model')
        const customSource = valueAfter('--custom-label') ? valueAfter('--gguf-dir') : null
        let setupText: string | null = null
        try { setupText = readFileSync(join(strataSourceDir(opts.backendPath), 'setup.py'), 'utf8') } catch { /* tags stay empty */ }
        const sendLine = (line: string) => sendServerLog({ id: opts.id, name: opts.name, stream: 'stdout', line, ts: Date.now() })
        const tags = parseFamilyTags(setupText, strataModuleReader(opts.backendPath))
        const checkpointDir = kvCheckpointsEnabled ? await resolveCheckpointFolder() : null
        finalArgs = withoutStrataServerArg(finalArgs, checkpointCard?.checkpoints?.enable?.arg ?? '--slot-save-path')
        checkpointDirectory = checkpointDir ?? undefined
        const strataEnv = await strataSpawnEnv(data.env)
        const checkpointError = await prepareStrataCheckpoint({
          cloneDir: opts.backendPath, args: finalArgs, checkpointDir, env: strataEnv,
          family, model, customSource, tags, log: sendLine
        })
        if (checkpointError) return { success: false, error: checkpointError }
        strataSpawn = buildStrataSpawn(opts.backendPath, finalArgs, strataEnv)
        if ('error' in strataSpawn) return { success: false, error: strataSpawn.error }
        await prepareDrafting({
          cloneDir: opts.backendPath, dataDir: data.dataDir, family, model, customSource,
          mode: drafter.mode, tags, env: strataEnv,
          io: { log: (line: string) => { sendLine(line); if (line.startsWith('Drafter:')) emitAppLog(opts.id, opts.name, line) } },
          installOnly: () => {
            const dry = buildStrataSpawn(opts.backendPath, [...finalArgs, '--no-start'], strataEnv)
            return 'error' in dry ? Promise.resolve(null) : runStrataStep(opts.backendPath, dry, sendLine)
          }
        })
      }
      // detached:true on POSIX so we get a new process group we can SIGKILL
      // wholesale (covers llama-server's child threads). On Windows we rely on
      // `taskkill /F /T` instead, so detached doesn't matter there.
      let cardSpawn: ReturnType<typeof buildCardSpawn> | null = null
      if (card) {
        if (!cardSupportsPlatform(card, process.platform)) return { success: false, error: cardUnsupportedMessage(card) }
        let launchArgs = finalArgs
        const configFile = card.launch.configFile
        if (configFile) {
          const made = configFileYaml(finalArgs, configModelName(basename(opts.modelPath ?? opts.name)), configFile)
          if ('error' in made) return { success: false, error: made.error }
          const dir = join(APP_ROOT, 'engine-configs')
          mkdirSync(dir, { recursive: true })
          const file = join(dir, `${opts.id.replace(/[^A-Za-z0-9._-]/g, '_')}.yaml`)
          // It can hold the API key: readable by this user only, also when the file was there already.
          writeFileSync(file, made.yaml, { mode: 0o600 })
          chmodSync(file, 0o600)
          launchArgs = [configFile.flag, file]
          emitAppLog(opts.id, opts.name, `Settings written to ${file}`)
        }
        cardSpawn = buildCardSpawn(exePath, launchArgs, cardEnvVars)
        if ('error' in cardSpawn) return { success: false, error: cardSpawn.error }
      }
      const proc = cardSpawn && !('error' in cardSpawn)
        ? spawn(cardSpawn.command, cardSpawn.args, cardSpawn.options)
        : strataSpawn && !('error' in strataSpawn)
        ? spawn(strataSpawn.command, strataSpawn.args, strataSpawn.options)
      : spawn(exePath, finalArgs, { detached: process.platform !== 'win32', stdio: 'pipe', cwd: dirname(exePath), windowsHide: false, env: engineRuntimeEnv(dirname(exePath)) })
      preferAsOomVictim(proc.pid)
      applyEngineMemoryLimit(proc.pid, s.modelDefaults?.guardrailFreeGB, (m: string) => emitAppLog(opts.id, opts.name, m))
      if (isStrata || card) {
        // Setup, the server and the engine's narration all arrive on these
        // two pipes; whole lines go to the Logs view, one entry per line.
        const readyLine = isStrata ? /^ready: https?:\/\// : card?.launch.ready?.log ? new RegExp(card.launch.ready.log) : null
        const emitLine = (stream: 'stdout' | 'stderr') => (text: string) => {
          sendServerLog({ id: opts.id, name: opts.name, stream, line: text, ts: Date.now() })
          if (isStrata) recordStrataLog(opts.id, text)
          if (!serverReadyFlags.get(opts.id) && readyLine?.test(text.trim())) {
            markReady(opts.id)
            emitAppLog(opts.id, opts.name, `Server ready - listening on port ${finalPort}`)
            return
          }
          const lower = text.toLowerCase()
          if (lower.includes('traceback') || lower.includes('error') || lower.includes('failed') || lower.includes('setup stopped')) {
            emitAppLog(opts.id, opts.name, `Warning: ${text.replace(/\s+/g, ' ').trim().slice(0, 300)}`)
          }
        }
        const outAsm = new LineAssembler()
        const errAsm = new LineAssembler()
        proc.stdout?.on('data', (d) => outAsm.push(d).forEach(emitLine('stdout')))
        proc.stderr?.on('data', (d) => errAsm.push(d).forEach(emitLine('stderr')))
        proc.stdout?.on('end', () => outAsm.end().forEach(emitLine('stdout')))
        proc.stderr?.on('end', () => errAsm.end().forEach(emitLine('stderr')))
      } else {
        // llama-server builds differ on which stream carries the "listening"
        // line (recent ones log everything to stderr), so both are scanned.
        const usesTls = finalArgs.includes('--ssl-cert-file')
        const detectServerReady = (line: string) => {
          if (!usesTls || serverReadyFlags.get(opts.id)) return
          const lower = line.toLowerCase()
          if (lower.includes('server is listening') || lower.includes('http server listening') || lower.includes('listening on') || lower.includes('all slots are initialized') || lower.includes('main: server listening')) {
            markReady(opts.id)
            emitAppLog(opts.id, opts.name, `Server ready - listening on port ${finalPort}`)
          }
        }
        // Stream server logs to all renderer windows for the Logs tab.
        proc.stderr?.on('data', (d) => {
          const line = d.toString()
          console.error('[llama-server]', line)
          sendServerLog({ id: opts.id, name: opts.name, stream: 'stderr', line, ts: Date.now() })
          // Surface important stderr events (errors/fatals) as
          // highlighted app-level logs so they aren't lost in the raw stream.
          try {
            const lower = line.toLowerCase()
            if (lower.includes('error') || lower.includes('fatal') || lower.includes('failed') || lower.includes('cannot') || lower.includes('abort')) {
              const trimmed = line.replace(/\s+/g, ' ').trim().slice(0, 300)
              if (trimmed) emitAppLog(opts.id, opts.name, `⚠ ${trimmed}`)
            }
            detectServerReady(line)
          } catch {}
        })
        proc.stdout?.on('data', (d) => {
          const line = d.toString()
          console.log('[llama-server]', line)
          sendServerLog({ id: opts.id, name: opts.name, stream: 'stdout', line, ts: Date.now() })
          // Detect lifecycle / generation / chat-request markers in
          // the llama-server output and emit enriched app-level logs for them.
          try {
            const lower = line.toLowerCase()
            // Model loaded / ready to serve.
            if (!modelLoadingFlags.get(opts.id) && (lower.includes('model loaded') || lower.includes('llama_model_loader') || lower.includes('load_tensors'))) {
              modelLoadingFlags.set(opts.id, true)
              emitAppLog(opts.id, opts.name, 'Model loaded — preparing server...')
            }
            // HTTP server listening (ready to accept requests).
            detectServerReady(line)
            // Chat completion request (user message hitting the API).
            if (lower.includes('chat/completions') || lower.includes('/v1/chat/completions')) {
              if (lower.includes('post') || lower.includes('request') || lower.includes(' 200 ')) {
                emitAppLog(opts.id, opts.name, '💬 Chat completion request received (user message)')
              }
            }
            // Generation completion — llama-server prints "print_timings:" after each
            // generation with prompt/predicted token stats.
            if (lower.includes('print_timings')) {
              const m = line.match(/n_predict\s*=\s*(\d+)/i) || line.match(/predicted\s+(\d+)\s+tokens/i)
              const n = m ? m[1] : ''
              emitAppLog(opts.id, opts.name, n ? `✨ Generation completed — ${n} tokens predicted` : '✨ Generation completed')
            }
            // System prompt / slot events (indicates system message processing).
            if (lower.includes('slot') && (lower.includes('system') || lower.includes('prompt processing'))) {
              const trimmed = line.replace(/\s+/g, ' ').trim().slice(0, 160)
              if (trimmed) emitAppLog(opts.id, opts.name, `🔧 ${trimmed}`)
            }
          } catch {}
        })
      }
      proc.on('error', (err: any) => {
        let msg = String(err)
        if (err.code === 'UNKNOWN' && opts.backendPath.toLowerCase().includes('arm64') && process.arch !== 'arm64') {
          msg = 'Architecture mismatch: You are trying to run an ARM64 backend on an x64 system. Please delete this backend in Settings and download the x64 version.'
        }
        console.error('[llama-server] spawn error:', msg)
        runningProcesses.delete(opts.id)
        serverReadyFlags.delete(opts.id)
        modelLoadingFlags.delete(opts.id)
        emitAppLog(opts.id, opts.name, `✖ Spawn error: ${msg}`)
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('model-error', { id: opts.id, error: msg })
        })
      })
      const serverApiKey = extractArgValue(finalArgs, '--api-key') || undefined
      runningProcesses.set(opts.id, {
        contextSize: Number(extractArgValue(finalArgs, isStrata ? '--context' : card?.params?.blocks?.find(b => b.kind === 'context')?.arg ?? '--ctx-size')) || 0,
        vision: metadataCache[opts.modelPath ?? '']?.hasVision === true || finalArgs.includes('--mmproj'),
        proc, port: finalPort, enginePort, proxied, byQueue: !!opts.byQueue,
        modelPath: (!isLlama ? opts.modelPath : extractArgValue(finalArgs, '--model', '-m')) || undefined,
        templateName: opts.name,
        checkpointsActive: kvCheckpointsEnabled,
        checkpointFile,
        checkpointDirectory,
        checkpoints: checkpointCard?.checkpoints,
        apiKey: serverApiKey,
        engine: isLlama ? undefined : engineId,
        cloneDir: isStrata ? opts.backendPath : undefined,
        dir: opts.backendPath
      })
      noteRunningEngines()
      const startedRunning = Date.now()
      // Begin polling this instance's /metrics endpoint.
      // What the load takes of the memory, for the queue to fit others beside it.
      if (proxied && modelMemory) {
        const measure = await modelMemory.loading(opts.id)
        const run = runningProcesses.get(opts.id)
        // Part of becoming ready, so the next load cannot start before the reading is taken.
        if (run) run.measured = (async () => {
          while (runningProcesses.get(opts.id)?.proc === proc) {
            if (serverReadyFlags.get(opts.id)) return measure()
            await new Promise(r => setTimeout(r, 250))
          }
        })().catch(() => {})
      }
      startTracking(opts.id, enginePort, opts.name, engineId, serverApiKey, describeRun(engineId, opts.backendPath), proxied)
      const readyHttp = card ? card.launch.ready?.http ?? (card.launch.ready?.log ? null : DEFAULT_READY.http) : isLlama ? '/health' : null
      if (readyHttp) {
        // Any answer below 500 means the server is listening; engines that
        // are still loading a model usually answer 503.
        const startedAt = Date.now()
        const probe = setInterval(() => {
          if (runningProcesses.get(opts.id)?.proc !== proc || serverReadyFlags.get(opts.id) || Date.now() - startedAt > 60 * 60 * 1000) { clearInterval(probe); return }
          const req = http.get({ host: '127.0.0.1', port: enginePort, path: readyHttp, timeout: 2000 }, res => {
            res.resume()
            const status = res.statusCode ?? 500
            if ((isLlama ? status === 200 : status < 500) && !serverReadyFlags.get(opts.id)) {
              markReady(opts.id)
              emitAppLog(opts.id, opts.name, `Server ready - listening on port ${finalPort}`)
            }
          })
          req.on('error', () => {})
          req.on('timeout', () => req.destroy())
        }, 1500)
      }
      // Kick off the KV cache checkpoint restore (if one applies) in the
      // background -- it waits on the server's /health itself, so it never
      // delays this function's own return.
      if (!opts.skipCheckpoint && kvCheckpointsEnabled) {
        const modelPathForCheckpoint = isLlama ? extractArgValue(finalArgs, '--model', '-m') : opts.modelPath ?? null
        const ctxSize = runningProcesses.get(opts.id)?.contextSize ?? 0
        if (modelPathForCheckpoint) {
          runningProcesses.get(opts.id)!.restore = restoreCheckpointWhenReady({
            templateId: opts.id, port: enginePort, modelPath: modelPathForCheckpoint,
            templateName: opts.name, ctxSize, enabled: kvCheckpointsEnabled,
            apiKey: extractArgValue(finalArgs, '--api-key') || undefined,
            spec: checkpointCard?.checkpoints,
            timeoutMs: isStrata ? 60 * 60 * 1000 : undefined,
            dir: checkpointDirectory ?? (checkpointFile ? dirname(checkpointFile) : undefined)
          })
        }
      }
      proc.on('exit', (exitCode, signal) => {
        // Guard against a STALE exit event: rapid stop→start→stop→start
        // cycles (exactly what benchmark/switch-template do, much faster
        // than a human clicking buttons ever would) can mean this process's
        // own OS-level exit is only reported well after a NEWER process for
        // the same Template id has already been spawned and is running
        // fine. Without this check, that late event would delete the
        // CURRENT (correct, alive) runningProcesses entry out from under
        // the new process and broadcast a bogus model-exited for it — the
        // Template visibly (and incorrectly) shows "inactive" even though
        // it's actually running, exactly what a self-benchmark's
        // stop→start→stop→start→(manual restart) sequence can trigger.
        const current = runningProcesses.get(opts.id)
        if (current && current.proc !== proc) return
        runningProcesses.delete(opts.id)
        closeModelGateways(current?.port ?? finalPort, enginePort, runningOnPort(finalPort) === undefined)
        noteRunningEngines()
        stopTracking(opts.id)
        modelMemory?.stopped(opts.id)
        reverseProxy?.queue.changed()
        syncProxy()
        const wasReady = serverReadyFlags.get(opts.id)
        // Stop removes the entry before the process ends, so one still here ended on its own. A
        // server that never loaded is retried only when it was killed, as a bad setting never loads.
        if (current && (wasReady || signal === 'SIGKILL' || exitCode === 137)) {
          if (Date.now() - startedRunning > 5 * 60 * 1000) cancelRestart(opts.id)
          void scheduleRestart(opts.id)
        }
        serverReadyFlags.delete(opts.id)
        modelLoadingFlags.delete(opts.id)
        // A server that dies at once is usually a missing library, which the
        // operating system reports only as an exit code.
        const why = !wasReady && exitCode ? explainExitCode(exitCode) : ''
        emitAppLog(opts.id, opts.name, wasReady ? '■ Model stopped' : `■ Process exited${exitCode ? ` with code ${exitCode}${exitCode > 255 ? ` (0x${(exitCode >>> 0).toString(16).toUpperCase()})` : ''}` : ''}${why ? `: ${why}` : ''}`)
        BrowserWindow.getAllWindows().forEach(win => {
          win.webContents.send('model-exited', { id: opts.id })
        })
      })
      if (opts.openBrowser) {
        // Extract ctx-size from finalArgs (which now always has it) for the
        // chat window badge. A value of 0 means "native" — pass undefined so
        // the badge isn't shown with a misleading "0"; the built-in web UI
        // reads the real n_ctx from the server's /props endpoint.
        const ctxIdx2 = finalArgs.indexOf(isStrata ? '--context' : '--ctx-size')
        const shortCtxIdx2 = isLlama ? finalArgs.indexOf('-c') : -1
        const cidx = ctxIdx2 !== -1 ? ctxIdx2 : shortCtxIdx2
        let ctxSize: number | undefined
        if (cidx !== -1 && cidx + 1 < finalArgs.length) {
          const v = parseInt(finalArgs[cidx + 1], 10)
          if (!isNaN(v) && v > 0) ctxSize = v
        }
        if (!isLlama) {
          // Strata only listens once the model is loaded, which takes
          // minutes (and far longer the first time, while it prepares the
          // model), so wait for the ready line instead of a fixed delay.
          const startedAt = Date.now()
          const waitForReady = setInterval(() => {
            if (!runningProcesses.has(opts.id) || runningProcesses.get(opts.id)!.proc !== proc || Date.now() - startedAt > 60 * 60 * 1000) {
              clearInterval(waitForReady)
            } else if (serverReadyFlags.get(opts.id)) {
              clearInterval(waitForReady)
              openChatWindow(finalPort, opts.name, ctxSize, chatTemplate)
            }
          }, 1000)
        } else setTimeout(() => {
          if (runningProcesses.has(opts.id)) {
            openChatWindow(finalPort, opts.name, ctxSize, chatTemplate)
          }
        }, 2500)
      }
      // Broadcast so any window's Templates list reflects "running" status
      // regardless of who triggered the start — the renderer's own manual
      // Start button already updates its local card status directly from
      // this same IPC response, but an MCP/skill-triggered start bypasses
      // that entirely (it calls this function directly, in-process, no
      // renderer round-trip). Without this broadcast the card would show
      // "idle" (Start button enabled) even though the process is really
      // running, and clicking Start would then fail with "Already running".
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) win.webContents.send('model-started', { id: opts.id, pid: proc.pid, port: finalPort })
      })
      return { success: true, pid: proc.pid, port: finalPort }
    } catch (err: any) {
      if (err.code === 'UNKNOWN' && opts.backendPath.toLowerCase().includes('arm64') && process.arch !== 'arm64') {
        return { success: false, error: 'Architecture mismatch: You are trying to run an ARM64 backend on an x64 system. Please delete this backend in Settings and download the x64 version.' }
      }
      return { success: false, error: String(err) }
    }
  }
  ipcMain.handle('run-model', async (_e, opts: { id: string; name: string; backendPath: string; exe: string; args: string[]; openBrowser: boolean; port: number; ignoreBaseUrlOverride?: boolean; skipCheckpoint?: boolean; checkpointMode?: CheckpointMode; engine?: EngineId; modelPath?: string; cardArgs?: Record<string, unknown> }) => runModelImpl(opts))

  // When base URL override is enabled, ALL port values are overridden.
  // The app ignores the template's original Server Port completely and uses
  // the override port. This applies to: run-model, open-chat-window, and
  // open-detached-chat-window.
  async function getOverridePort(): Promise<number | null> {
    try {
      const s = await loadSettings()
      if (s.baseUrlOverride?.enabled) {
        const p = s.baseUrlOverride.port || 1234
        if (p > 0 && p < 65536) return p
      }
    } catch {}
    return null
  }

  async function chatPort(port: number, name?: string, template?: ChatTemplateContext): Promise<number> {
    const saved = template ? null : listTemplatesImpl().find(t => t.name === name)
    const ignore = template ? template.ignoreBaseUrlOverride === true : saved?.args?.['__ignoreBaseUrlOverride'] === true
    return (ignore ? null : await getOverridePort()) ?? port
  }

  async function resolveChatUrl(port: number, name?: string, template?: ChatTemplateContext): Promise<string> {
    // A detached tab passes back the port it already shows.
    if (isGatewayPort(port)) return `http://127.0.0.1:${port}`
    // A Template can opt out of the global override, just as it can at launch.
    return chatUrlFor(await chatPort(port, name, template), name, template)
  }

  const runningOnPort = (port: number) => [...runningProcesses.entries()].find(([, r]) => r.port === port)

  // Installed llama.cpp builds, the one Templates follow by default first.
  async function llamaBuilds(): Promise<BackendVersion[]> {
    const chosen = (await loadSettings()).globalBackend
    const builds = (await listBackendsImpl()).filter(b => engineOf(b) === 'llama.cpp')
    const rank = (b: BackendVersion) => (b.backendKey === chosen?.backendKey ? 2 : 0) + (b.name === chosen?.backendVersion ? 1 : 0)
    return builds.sort((a, b) => rank(b) - rank(a))
  }

  // Which page shows a running engine's chat: llama.cpp serves its own UI. Another engine is shown through
  // llama.cpp's UI, unless the Template asks for the engine's own page (its card's chatPath) or no llama.cpp build
  // can provide the UI. Null when nothing XLM Studio started listens on the port.
  // The chat windows onto one engine's port, and onto the Template's port when nothing is left to answer there.
  function closeModelGateways(port: number, enginePort: number, answeredPort: boolean): void {
    closeGateways({ enginePort })
    if (answeredPort || !runningOnPort(port)) closeGateways({ enginePort: port })
  }

  async function chatPlan(port: number, name?: string, template?: ChatTemplateContext) {
    const first = runningOnPort(port)
    const found = [...runningProcesses.entries()].find(([id, r]) => r.port === port && (template ? id === template.id : r.templateName === name))
      ?? [...runningProcesses.entries()].find(([, r]) => r.port === port && r.templateName === name) ?? first
    if (!found) return null
    const [id, run] = found
    // A llama.cpp entry records no engine.
    const engine = run.engine ?? 'llama.cpp'
    const own = engine === 'llama.cpp' ? '/' : (engineCardOf(engine) ?? nativeCardOf(engine))?.chatPath
    const ownPath = !own || own === '/' ? '' : own
    const savedTemplate = listTemplatesImpl().find(t => t.id === id)
    const liveTemplate = template?.id === id ? template : undefined
    const currentTemplate = liveTemplate ?? savedTemplate
    const info = () => ({ alias: currentTemplate?.name ?? '', contextSize: run.contextSize ?? 0, vision: !!run.vision })
    const useOwn = engine === 'llama.cpp' || (!!own && (liveTemplate ? liveTemplate.engineChatUi : savedTemplate?.args?.[ENGINE_CHAT_UI_KEY]) === true)
    // Chat requests count as the port's work, so a switch waits for them like for any other.
    const track: TrackRequest = request => {
      const release = reverseProxy!.queue.hold(id)
      const tracked = trackRequest(id)(request)
      return {
        progress: tracked.progress,
        done: result => {
          reverseProxy!.queue.note(id, { conversation: 'chat', offeredTools: false, calledTools: false, aborted: result.aborted })
          release()
          tracked.done(result)
        }
      }
    }
    const behind = run.proxied ? { targetPort: run.enginePort, track } : {}
    // Not the model the Template's port answers with, so its chat goes to its engine's port.
    const beside = found[0] !== first![0]
    return { id, name: currentTemplate?.name ?? name ?? id, own, ownPath, info, useOwn, behind, beside, gatewayId: beside ? run.enginePort : port }
  }

  // llama.cpp builds that may serve the UI, newest choice first.
  async function uiBuilds() {
    return (await llamaBuilds()).slice(0, 3).map(b => ({ exe: join(b.path, b.exe), env: engineRuntimeEnv(dirname(join(b.path, b.exe))) }))
  }

  function noUiNotice(id: string, name: string, own: string | undefined): void {
    emitAppLog(id, name, own
      ? 'No installed llama.cpp build can serve its chat UI, so the engine\'s own page is opened.'
      : 'This engine has no web page. Install a llama.cpp build to chat with it in its UI.')
  }

  async function chatUrlFor(port: number, name?: string, template?: ChatTemplateContext): Promise<string> {
    const direct = `http://127.0.0.1:${port}`
    const plan = await chatPlan(port, name, template)
    if (!plan) return direct
    if (plan.useOwn && plan.beside) {
      const own = await openGateway({ scope: 'local', enginePort: plan.gatewayId, ...plan.behind, host: '127.0.0.1', llama: null, info: plan.info })
      return `http://127.0.0.1:${own}${plan.ownPath}`
    }
    if (plan.useOwn) return direct + plan.ownPath
    for (const llama of await uiBuilds()) {
      const gatewayPort = await openGateway({ scope: 'local', enginePort: plan.gatewayId, ...plan.behind, host: '127.0.0.1', llama, info: plan.info }).catch(() => null)
      if (gatewayPort !== null) return `http://127.0.0.1:${gatewayPort}`
    }
    noUiNotice(plan.id, plan.name, plan.own)
    return direct + plan.ownPath
  }

  // The same choice for a device signed in to the web UI, which cannot reach the engine itself.
  openRemoteChat = async (port, access, name, template) => {
    const plan = await chatPlan(await chatPort(port, name, template), name, template)
    if (!plan) return null
    const open = (llama: ChatUiRequest['llama']) =>
      openGateway({ scope: 'remote', enginePort: plan.gatewayId, ...plan.behind, host: '0.0.0.0', llama, info: plan.info, ...access }).catch(() => null)
    if (!plan.useOwn) {
      for (const llama of await uiBuilds()) {
        const gatewayPort = await open(llama)
        if (gatewayPort !== null) return { port: gatewayPort, path: '' }
      }
      noUiNotice(plan.id, plan.name, plan.own)
    }
    const gatewayPort = await open(null)
    return gatewayPort === null ? null : { port: gatewayPort, path: plan.ownPath }
  }

  function openChatWindow(port: number, name?: string, ctxSize?: number, template?: ChatTemplateContext) {
    const templateName = template?.name || name || `Port ${port}`
    const ctxParam = ctxSize ? `&ctx=${ctxSize}` : ''
    const templateParam = template ? `&template=${encodeURIComponent(JSON.stringify(template))}` : ''
    resolveChatUrl(port, name, template).then(chatUrl => {
    if (sharedChatWindow && !sharedChatWindow.isDestroyed()) {
      if (sharedChatWindow.isMinimized()) sharedChatWindow.restore()
      sharedChatWindow.show()
      sharedChatWindow.focus()
      sharedChatWindow!.webContents.send('add-chat-tab', { url: chatUrl, name: templateName, ctxSize, template })
      return
    }
    {
    const icon = resolveAppIcon()
    let x: number | undefined
    let y: number | undefined
    const width = 1024
    const height = 768
    const mainWin = BrowserWindow.getAllWindows().find(w => {
      try { const url = w.webContents.getURL(); return !url.includes('chat_url') } catch { return false }
    })
    if (mainWin && !mainWin.isDestroyed()) {
      const bounds = mainWin.getBounds()
      x = Math.round(bounds.x + (bounds.width - width) / 2)
      y = Math.round(bounds.y + (bounds.height - height) / 2)
    }
    sharedChatWindow = new BrowserWindow({
      width, height, show: true, autoHideMenuBar: true,
      title: 'XLM Studio - Llama-UI',
      titleBarStyle: 'hiddenInset',
      backgroundColor: appShouldUseDarkBackground() ? '#0a0a0a' : '#ffffff',
      ...(icon ? { icon } : {}),
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    sharedChatWindow.on('closed', () => { sharedChatWindow = null })
    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (rendererUrl) {
      sharedChatWindow.loadURL(`${rendererUrl}?chat_url=${encodeURIComponent(chatUrl)}&name=${encodeURIComponent(templateName)}${ctxParam}${templateParam}`)
    } else {
      const query: Record<string, string> = { chat_url: chatUrl, name: templateName }
      if (ctxSize) query.ctx = String(ctxSize)
      if (template) query.template = JSON.stringify(template)
      sharedChatWindow.loadFile(join(__dirname, '../renderer/index.html'), { query })
    }
    }  // close block
    })  // close resolveChatUrl().then()
  }

  ipcMain.handle('open-chat-window', (_e, port: number, name: string, ctxSize?: number, template?: ChatTemplateContext) => openChatWindow(port, name, ctxSize, template))
  allowFramedEngineUi(url => {
    const port = Number(new URL(url).port)
    const run = runningOnPort(port)?.[1]
    return !!run?.engine && run.engine !== 'llama.cpp'
  })
  // The bundled llama.cpp webui is a PWA (vite-plugin-pwa, "prompt for
  // update" mode): every navigation to its origin makes the browser
  // byte-compare the currently served service-worker script against
  // whatever it last had registered for that exact origin, and pops the
  // "a new version is available" toast the instant they differ. Since
  // Templates are commonly pinned to a fixed port and different backend
  // versions get run on that same port over time (a different llama.cpp
  // build genuinely does ship different webui bytes), a *stale* SW
  // registration left over from an earlier template/session on that port
  // makes the toast fire on the very first load of a brand new chat tab --
  // before the user has done anything this session for it to be reacting
  // to. That's the false positive being reported. The SW's own live check
  // (a page that's been open and mounted noticing a real change installed
  // underneath it while it's still running) is the legitimate case and
  // is untouched by this: it happens entirely inside the iframe's own JS
  // after it's loaded, not via anything cleared here.
  // The fix is to clear just that origin's service-worker registration and
  // its precache (Cache Storage) right before a genuinely first-time
  // navigation for it in this window, so the fresh load registers cleanly
  // against whatever is actually running now instead of comparing against
  // a leftover record. This is deliberately scoped to those two storage
  // types only: conversations live in IndexedDB (Dexie, per the webui's
  // own docs), which this never touches, so no chat history is at risk.
  // Called from the renderer (ChatWindow.tsx) at the one point it knows
  // for certain a tab's iframe is about to mount for the first time --
  // switching back to an already-open tab never calls this, since no new
  // navigation happens there for the clear to protect.
  // llama.cpp's UI installs a service worker that goes on serving its page on that port, whatever
  // engine listens there next. A chat frame's worker is stored apart (third-party partitioning), where
  // clearing by origin does not reach it, so every worker and worker cache is dropped. Conversations
  // live in other storage and stay.
  ipcMain.handle('reset-chat-origin', async () => {
    try {
      await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
      return { success: true }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('open-detached-chat-window', async (_e, port: number, name: string, template?: ChatTemplateContext) => {
    const chatUrl = await resolveChatUrl(port, name, template)
    const templateName = template?.name || name || `Port ${port}`
    const icon = resolveAppIcon()
    let x: number | undefined
    let y: number | undefined
    const width = 1024
    const height = 768
    const mainWin = BrowserWindow.getAllWindows().find(w => {
      try { const url = w.webContents.getURL(); return !url.includes('chat_url') } catch { return false }
    })
    if (mainWin && !mainWin.isDestroyed()) {
      const bounds = mainWin.getBounds()
      x = Math.round(bounds.x + (bounds.width - width) / 2)
      y = Math.round(bounds.y + (bounds.height - height) / 2)
    }
    const detachedWin = new BrowserWindow({
      width, height, show: true, autoHideMenuBar: true,
      title: 'XLM Studio - Llama-UI',
      titleBarStyle: 'hiddenInset',
      backgroundColor: appShouldUseDarkBackground() ? '#0a0a0a' : '#ffffff',
      ...(icon ? { icon } : {}),
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (rendererUrl) {
      detachedWin.loadURL(`${rendererUrl}?chat_url=${encodeURIComponent(chatUrl)}&name=${encodeURIComponent(templateName)}&detached=true${template ? `&template=${encodeURIComponent(JSON.stringify(template))}` : ''}`)
    } else {
      detachedWin.loadFile(join(__dirname, '../renderer/index.html'), { query: { chat_url: chatUrl, name: templateName, detached: 'true', ...(template ? { template: JSON.stringify(template) } : {}) } })
    }
  })
  ipcMain.handle('notify-tab-moved', (_e, url: string) => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('tab-moved-elsewhere', { url })
    })
  })
  // ----- Keep open: bring back a Main Template whose engine died -----
  const restarts = new Map<string, { attempts: number; timer?: NodeJS.Timeout }>()
  function cancelRestart(id: string): void {
    clearTimeout(restarts.get(id)?.timer)
    restarts.delete(id)
  }
  async function wantsRestart(id: string): Promise<Record<string, any> | null> {
    const s = await loadSettings()
    if (!s.keepOpen || !s.autostartMainTemplates || runningProcesses.has(id)) return null
    const t = listTemplatesImpl().find(t => t.id === id && t.mainForPort === true)
    // Another Template may have been switched in on its port since.
    return t && !reverseProxy?.queue.waiting && !runningOnPort(effectiveTemplatePort(t, s.baseUrlOverride)) ? t : null
  }
  async function scheduleRestart(id: string): Promise<void> {
    const t = await wantsRestart(id)
    if (!t) return
    const attempts = restarts.get(id)?.attempts ?? 0
    const seconds = Math.min(5 * 2 ** attempts, 60)
    clearTimeout(restarts.get(id)?.timer)
    emitAppLog(id, t.name, `Keep open: starting "${t.name}" again in ${seconds} s`)
    const timer = setTimeout(async () => {
      const now = await wantsRestart(id)
      if (!now) return
      try {
        const res = await toolTemplateAction({ template: now.id, action: 'start' }, { internal: true }) as { success?: boolean; error?: string }
        if (res.success === false) emitAppLog(id, now.name, `Keep open: the start failed: ${res.error}`)
      }
      catch (err) { emitAppLog(id, now.name, `Keep open: the start failed: ${(err as Error).message}`) }
      if (!runningProcesses.has(id) && restarts.has(id)) void scheduleRestart(id)
    }, seconds * 1000)
    restarts.set(id, { attempts: attempts + 1, timer })
  }

  async function stopModelImpl(id: string, opts?: { skipCheckpoint?: boolean }) {
    cancelRestart(id)
    const entry = runningProcesses.get(id)
    if (!entry) return { success: true, alreadyStopped: true }
    const { proc, port, enginePort } = entry
    const answeredPort = runningOnPort(port)?.[0] === id
    modelMemory?.stopped(id)
    runningProcesses.delete(id)  // remove immediately so a concurrent Start doesn't see "Already running"
    closeModelGateways(port, enginePort, answeredPort)
    noteRunningEngines()
    serverReadyFlags.delete(id)
    modelLoadingFlags.delete(id)
    // Save the KV cache checkpoint before killing the process -- once the
    // process is gone the slot (and everything in it) is gone with it.
    // entry.checkpointsActive is the resolved value from launch time (global
    // switch and this Template's own override already folded together, see
    // runModelImpl) -- it's false whenever this Start never got
    // --slot-save-path in the first place, so saveSlotCheckpoint would have
    // nothing to save against. opts.skipCheckpoint additionally lets this
    // particular Stop call opt out even when checkpointing was active
    // (benchmark's internal stop/restart cycle, see toolBenchmark).
    if (!opts?.skipCheckpoint && entry.modelPath) {
      await saveSlotCheckpoint({
        port: enginePort, modelPath: entry.modelPath, templateId: id, templateName: entry.templateName || id,
        enabled: !!entry.checkpointsActive, apiKey: entry.apiKey, spec: entry.checkpoints,
        dir: entry.checkpointDirectory ?? (entry.checkpointFile ? dirname(entry.checkpointFile) : undefined)
      })
    }
    // Kill the whole process tree (children included) and wait for the process
    // to actually exit. This fixes the Stop→Start race where the port was still
    // bound when the user clicked Start again right after Stop.
    await killProcessTree(proc, entry.checkpointDirectory ? { graceMs: CHECKPOINT_DIRECTORY_STOP_GRACE_MS } : entry.checkpointFile ? { graceMs: CHECKPOINT_STOP_GRACE_MS } : stopGrace(entry.engine, 20000))
    if (entry.checkpointFile && entry.modelPath) await recordEngineCheckpoint(entry.checkpointFile, { modelPath: entry.modelPath, templateId: id, templateName: entry.templateName || id })
    // Now poll the port until the OS releases the listening socket. This is the
    // critical step: without it, a rapid restart reports "port already in use".
    await waitForPortFree(enginePort, 8000, 100)
    reverseProxy?.queue.changed()
    syncProxy()
    // The updater skips running engines; retry after the last one stops.
    if (!opts?.skipCheckpoint && (await loadSettings()).autoUpdateTrackedEngines) {
      void autoUpdateOutdated().catch(() => {})
    }
    return { success: true }
  }
  ipcMain.handle('stop-model', async (_e, id: string, opts?: { skipCheckpoint?: boolean }) => {
    reverseProxy?.forget(id)
    return stopModelImpl(id, opts)
  })
  // A snapshot of the live processes, for a window that missed the model-started
  // broadcasts: autostart at launch, like an MCP-triggered start, can fire while
  // the renderer is still loading or before its window exists at all.
  ipcMain.handle('get-running-templates', () =>
    Array.from(runningProcesses.entries()).map(([id, r]) => ({ id, pid: r.proc.pid, port: r.port, ready: serverReadyFlags.get(id) === true })))

  // ----- Reverse proxy -----
  // The Templates it can start. One serving TLS is left out, as its engine listens on the port itself.
  async function proxyTemplates(): Promise<ProxyTemplate[]> {
    const override = (await loadSettings()).baseUrlOverride
    return listTemplatesImpl().flatMap(t => {
      const args: Record<string, unknown> = t.args || {}
      const custom = customArgsLaunchTokens(args[CUSTOM_ARGS_KEY])
      if (!t.modelPath || args['--ssl-cert-file'] || custom.some(a => a.startsWith('--ssl-'))) return []
      const value = (flag: string): string => {
        const at = custom.indexOf(flag)
        return String((at >= 0 ? custom[at + 1] : args[flag]) ?? '')
      }
      const follows = !!override?.enabled && args['__ignoreBaseUrlOverride'] !== true
      const own = value('--host')
      const host = follows && override!.serveOnLocalNetwork ? '0.0.0.0'
        : own && !/^(localhost|::1|127\.)/.test(own) ? own : '127.0.0.1'
      let keys = follows && override!.apiKeyEnabled && override!.apiKey ? override!.apiKey : value('--api-key')
      try { if (!keys && value('--api-key-file')) keys = readFileSync(value('--api-key-file'), 'utf-8').replace(/\r?\n/g, ',') } catch { /* the engine reports it */ }
      return [{
        id: t.id, name: t.name, modelId: templateModelId(t as any) || t.name, modelPath: t.modelPath, main: t.mainForPort === true,
        port: effectiveTemplatePort(t, override), lan: host !== '127.0.0.1', host, keys: keys.split(',').map(k => k.trim()).filter(Boolean)
      }]
    })
  }

  async function engineReady(id: string): Promise<void> {
    const proc = runningProcesses.get(id)?.proc
    const deadline = Date.now() + 60 * 60 * 1000
    for (;;) {
      const run = runningProcesses.get(id)
      if (!run || run.proc !== proc) throw new Error('The model stopped before it was ready. The Logs tab has the reason.')
      // The saved KV cache goes back in before the first request.
      if (serverReadyFlags.get(id)) {
        await run.measured
        return run.restore
      }
      if (Date.now() > deadline) throw new Error('The model did not become ready in time')
      await new Promise(r => setTimeout(r, 250))
    }
  }

  // What a Template's model takes to load, as far as its files say.
  async function memoryModel(id: string): Promise<MemoryModel | null> {
    const t = listTemplatesImpl().find(t => t.id === id)
    if (!t?.modelPath) return null
    const args: Record<string, unknown> = t.args || {}
    const files = [t.modelPath, args['--mmproj'], args['--spec-draft-model'], args['--model-draft']].filter((f): f is string => typeof f === 'string' && !!f)
    let weightsBytes = 0
    for (const f of files) weightsBytes += (await ggufSetSize(f)).bytes
    const metadata = /\.gguf$/i.test(t.modelPath) ? await getGgufMetadataImpl(t.modelPath).catch(() => null) : null
    const layers = args['--gpu-layers'] ?? args['--n-gpu-layers']
    const unrelated = ['--port', '--host', '--api-key', '__checkpointMode']
    return {
      signature: JSON.stringify([t.modelPath, t.backendKey, t.backendVersion, t.backendType, Object.entries(args).filter(([k]) => !unrelated.includes(k)).sort()]),
      weightsBytes,
      contextSize: Number(args['--ctx-size']) || Math.min(metadata?.contextLength ?? 8192, 65536),
      cpuOnly: (layers !== undefined && String(layers) === '0') || args['--device'] === 'none' || t.backendType === 'cpu',
      estimable: engineOf(t) !== 'strata',
      metadata
    }
  }

  modelMemory = createModelMemory({
    storePath: join(APP_ROOT, 'memory-use.json'),
    describe: memoryModel,
    machine: async () => {
      const [gpu, ram] = await Promise.all([getVramInfoImpl(), getSystemRamImpl()])
      const separate = gpu.totalVRAMMB > 0 && gpu.gpuType !== 'integrated'
      return {
        vram: separate ? { freeMB: gpu.freeVRAMMB, totalMB: gpu.totalVRAMMB } : null,
        ram: { freeMB: ram.freeRAMMB, totalMB: ram.totalRAMMB }
      }
    }
  })

  reverseProxy = createReverseProxy({
    enabled: async () => (await loadSettings()).reverseProxy !== false,
    templates: proxyTemplates,
    running: () => [...runningProcesses.entries()].map(([id, r]) => ({
      id, name: r.templateName ?? id, port: r.port, enginePort: r.enginePort, proxied: r.proxied, byQueue: r.byQueue, ready: serverReadyFlags.get(id) === true
    })),
    starting: port => portStarts.get(port),
    start: async id => {
      const res = await toolTemplateAction({ template: id, action: 'start' }, { internal: true, wait: false, byQueue: true }) as { success?: boolean; error?: string }
      return { success: res.success !== false, error: res.error }
    },
    stop: id => stopModelImpl(id),
    ready: engineReady,
    fits: id => modelMemory!.fits(id),
    uses: (id, tier) => modelMemory!.uses(id, tier),
    soleRun: async () => !!(await loadSettings()).soleRun,
    queueTimeoutMs: async () => (await loadSettings()).queueTimeoutMinutes! * 60_000,
    idleLimitMs: async () => (await loadSettings()).idleUnloadMinutes! * 60_000,
    observe: (headers, body, templateId) => agentHub?.observe(headers, body, templateId),
    describe: id => {
      const t = listTemplatesImpl().find(t => t.id === id)
      if (!t) return null
      let override: BaseUrlOverride | undefined
      try { override = JSON.parse(readFileSync(SETTINGS_PATH, 'utf-8')).baseUrlOverride } catch { override = DEFAULT_SETTINGS.baseUrlOverride }
      return { name: t.name, port: runningProcesses.get(id)?.port ?? effectiveTemplatePort(t, override) }
    },
    track: trackRequest,
    log: (templateId, message, warn) => {
      emitAppLog(templateId ?? 'reverse-proxy', (templateId && getLiveTemplateName(templateId)) || 'Reverse proxy', message)
      if (warn) BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('proxy-notice', { message }) })
    }
  })
  const reverseProxyStatus = async () => {
    const s = await loadSettings()
    return { enabled: s.reverseProxy !== false, soleRun: !!s.soleRun, idleUnloadMinutes: s.idleUnloadMinutes!, queueTimeoutMinutes: s.queueTimeoutMinutes!, ...reverseProxy!.status(), queue: reverseProxy!.queue.status() }
  }
  // ----- Agent messaging -----
  // A wake waits for its agent's model like a request does. Nothing to wait for when the model is
  // unknown, serves outside the proxy, or the proxy is off.
  async function queueTurn(templateId: string): Promise<(() => void) | null> {
    if ((await loadSettings()).reverseProxy === false || !proxyStarted) return null
    const template = (await proxyTemplates()).find(t => t.id === templateId)
    if (!template || runningProcesses.get(templateId)?.proxied === false) return null
    const grant = await reverseProxy!.queue.acquire(template.port, () => ({ target: templateId, via: 'name' }), () => {}, true)
    if (!grant || !('release' in grant)) throw new Error(grant?.error ?? 'the model could not be loaded')
    return grant.release
  }
  // Sessions, mailboxes and keys belong to this machine, so they stay out of a shared data folder.
  const messagingDir = join(APP_ROOT, 'agents')
  const messagingLog = (message: string) => emitAppLog('agent-messaging', 'Agent messaging', message)
  agentHub = createAgentHub({
    dir: messagingDir,
    turn: queueTurn,
    lastServed: () => reverseProxy!.queue.lastServed ?? runningProcesses.keys().next().value ?? null,
    templateName: id => getLiveTemplateName(id) ?? null,
    findTemplate: name => listTemplatesImpl().find(t => t.id === name || t.name === name || templateModelId(t as any) === name)?.id ?? null,
    findCommand,
    paused: () => !!reverseProxy?.queue.waiting,
    sendPeer: (node, payload) => carriers!.sendPeer(node, payload),
    sendEmail: (to, subject, body) => carriers!.sendEmail(to, subject, body),
    sendGit: (channel, message) => carriers!.sendGit(channel, message),
    log: messagingLog,
    secrets: {
      seal: v => (safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(v).toString('base64') : v),
      open: v => (v.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')) : v)
    }
  })
  carriers = createCarriers({ dir: messagingDir, hub: () => agentHub!, githubToken: getGithubToken, log: messagingLog })

  // Secrets stay in the main process; the window sees only that one is set.
  const MASK = '********'
  async function messagingStatus(): Promise<AgentMessagingStatus> {
    const s = agentHub!.settings
    return {
      settings: { ...s, tailnet: { ...s.tailnet, secret: s.tailnet.secret && MASK }, email: { ...s.email, apiKey: s.email.apiKey && MASK } },
      agents: agentHub!.agents().map(a => ({
        ...a, marker: '', unread: agentHub!.unreadCount(a.key), state: agentHub!.state(a.key),
        templateName: (a.template && getLiveTemplateName(a.template)) || null
      })),
      recent: agentHub!.records().slice(-30).reverse().map(({ body, ...r }) => r),
      listening: carriers!.listening(),
      localAccounts: await carriers!.localAccounts(),
      problems: carriers!.problems()
    }
  }
  ipcMain.handle('get-agent-messaging', () => messagingStatus())
  ipcMain.handle('get-agent-board', () => agentHub!.board())
  ipcMain.handle('get-agent-message-text', (_e, id: string, to: string | null) => agentHub!.messageText(id, to))
  ipcMain.handle('save-agent-messaging', async (_e, next: AgentMessagingSettings) => {
    const current = agentHub!.settings
    if (next.tailnet.secret === MASK) next.tailnet.secret = current.tailnet.secret
    if (next.email.apiKey === MASK) next.email.apiKey = current.email.apiKey
    agentHub!.setSettings(next)
    await carriers!.listen()
    return messagingStatus()
  })
  ipcMain.handle('remove-agent', (_e, key: string) => {
    agentHub!.forget(key)
    return messagingStatus()
  })

  async function setSoleRun(enabled: boolean, keep?: string | null): Promise<void> {
    const s = await loadSettings()
    s.soleRun = enabled
    await saveSettings(s)
    if (enabled) void reverseProxy!.queue.trim(keep)
    else reverseProxy!.queue.changed()
  }
  ipcMain.handle('get-reverse-proxy', () => reverseProxyStatus())
  ipcMain.handle('set-reverse-proxy', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.reverseProxy = !!enabled
    if (!enabled) reverseProxy!.queue.releaseWait({ restore: false })
    await saveSettings(s)
    await reverseProxy!.sync()
    return reverseProxyStatus()
  })
  ipcMain.handle('set-sole-run', async (_e, enabled: boolean) => {
    await setSoleRun(!!enabled)
    return reverseProxyStatus()
  })
  ipcMain.handle('set-idle-unload', async (_e, minutes: number) => {
    const s = await loadSettings()
    s.idleUnloadMinutes = Math.min(24 * 60, Math.max(0, Math.round(Number(minutes) || 0)))
    await saveSettings(s)
    return reverseProxyStatus()
  })
  ipcMain.handle('set-queue-timeout', async (_e, minutes: number) => {
    const s = await loadSettings()
    s.queueTimeoutMinutes = Math.min(24 * 60, Math.max(0, Math.round(Number(minutes) || 0)))
    await saveSettings(s)
    reverseProxy!.queue.changed()
    return reverseProxyStatus()
  })
  ipcMain.handle('skip-queue-turn', async () => {
    reverseProxy!.queue.skipTurn()
    return reverseProxyStatus()
  })
  ipcMain.handle('release-queue-wait', async () => {
    reverseProxy!.queue.releaseWait()
    return reverseProxyStatus()
  })
  // The models an agent has stopped on each port and not yet replaced.
  const agentStopped = new Map<number, Set<string>>()
  async function agentAction(id: string, action: 'start' | 'stop'): Promise<void> {
    const t = listTemplatesImpl().find(t => t.id === id)
    // During a wait the job starts and stops models for itself; no name should follow them.
    if (!t || reverseProxy?.queue.waiting) return
    const port = effectiveTemplatePort(t, (await loadSettings()).baseUrlOverride)
    const stopped = agentStopped.get(port) ?? new Set<string>()
    if (action === 'stop') {
      if (runningProcesses.has(id)) agentStopped.set(port, stopped.add(id))
    } else if (stopped.size > 0) {
      agentStopped.delete(port)
      stopped.delete(id)
      if (stopped.size > 0) reverseProxy?.handover(port, [...stopped], id)
    }
  }

  // ----- Backends: tracker (global check for updates across all tracked repos) -----
  let cancelBackendDl: (() => void) | null = null
  // Only one backend download actually runs at a time (cancelBackendDl is a
  // single handle) -- a second request while one is running is queued
  // rather than rejected, and runs automatically once its turn comes. A
  // single tracked backend can now have SEVERAL of its own variants queued
  // at once (e.g. "Update" queuing every outdated type for one fork), so
  // the active/queued slot is identified by (trackedId, assetName) together,
  // not trackedId alone.
  let activeDownloadTrackedId: string | null = null
  let activeDownloadAssetName: string | null = null
  interface QueuedDownload {
    opts: { url: string; version: string; assetName: string; backendKey: string; trackedId?: string; rootDir?: string }
    sender: Electron.WebContents
    resolve: (result: { success: boolean; path?: string; error?: string; deletedOld?: string[] }) => void
  }
  const downloadQueue: QueuedDownload[] = []

  function sendDownloadProgress(sender: Electron.WebContents, data: { percent: number; phase: string; trackedId: string | null; assetName: string; queuePosition?: number }) {
    if (!sender.isDestroyed()) sender.send('download-progress', data)
  }
  // Tells every still-queued item its current position (1-based, ahead of
  // the one actively downloading) so the UI can show "Queued (#N)" instead
  // of leaving it looking stuck.
  function broadcastQueuePositions(): void {
    downloadQueue.forEach((q, i) => {
      sendDownloadProgress(q.sender, { percent: 0, phase: 'queued', trackedId: q.opts.trackedId || null, assetName: q.opts.assetName, queuePosition: i + 1 })
    })
  }

  async function runQueuedDownload(q: QueuedDownload): Promise<void> {
    const { opts, sender } = q
    const archivePath = join(app.getPath('temp'), opts.assetName)
    const isTarGz = /\.(tar\.gz|tgz)$/i.test(opts.assetName)
    // A card engine's download is one build, not a GPU variant of one: it has a type of its own.
    const cardEntry = opts.trackedId ? (await loadSettings()).trackedBackends.find(x => x.id === opts.trackedId && isCardGit(x)) : undefined
    const backendType = cardEntry ? CARD_RELEASE_TYPE : extractBackendTypeFromAssetName(opts.assetName)
    const cardOfEntry = cardEntry ? engineCardOf(engineOf(cardEntry)) : null
    if (cardOfEntry && !cardSupportsPlatform(cardOfEntry, process.platform)) {
      q.resolve({ success: false, error: cardUnsupportedMessage(cardOfEntry) })
      return
    }
    activeDownloadTrackedId = opts.trackedId || null
    activeDownloadAssetName = opts.assetName
    try {
      sendDownloadProgress(sender, { percent: 0, phase: 'downloading', trackedId: activeDownloadTrackedId, assetName: opts.assetName })
      await new Promise<void>((resolve, reject) => {
        // The data callback fires per network chunk (thousands per second on
        // a fast link); every IPC message re-renders subscribed views, so
        // only forward a change in whole percent, at most every 100 ms.
        let lastPercent = 0
        let lastSentAt = 0
        cancelBackendDl = startDownload(opts.url, archivePath, 0,
          (r, t) => {
            const percent = t > 0 ? Math.round(r / t * 100) : 0
            const now = Date.now()
            if (percent === lastPercent || now - lastSentAt < 100) return
            lastPercent = percent
            lastSentAt = now
            sendDownloadProgress(sender, { percent, phase: 'downloading', trackedId: activeDownloadTrackedId, assetName: opts.assetName })
          },
          resolve, reject)
      })
      cancelBackendDl = null
      sendDownloadProgress(sender, { percent: 100, phase: 'extracting', trackedId: activeDownloadTrackedId, assetName: opts.assetName })
      const versionHint = opts.version || opts.assetName.replace(/\.(zip|tar\.gz|tgz)$/i, '')
      const { versionDir } = await smartExtractBackend({
        archivePath,
        backendKey: opts.backendKey,
        backendType,
        versionHint,
        isTarGz,
        rootDir: opts.rootDir
      })
      // An archive without the card's launcher is not an install of that engine.
      const card = cardEntry ? engineCardOf(engineOf(cardEntry)) : null
      if (card) {
        const fsApi = { exists: (p: string) => existsSync(p), list: (p: string) => { try { return readdirSync(p) } catch { return [] } } }
        const candidates = cardLauncherCandidates(card, process.platform)
        if (!findLauncher(versionDir, candidates, fsApi)) {
          await rmrf(versionDir)
          try { unlinkSync(archivePath) } catch { /* already gone */ }
          q.resolve({ success: false, error: `${opts.assetName} has none of the files ${card.label}'s card names as its launcher (${candidates.join(', ')}).` })
          return
        }
      }
      const trackedEntry = opts.trackedId ? (await loadSettings()).trackedBackends.find(x => x.id === opts.trackedId) : undefined
      await writeInstallMarker(versionDir, { via: 'release', repo: trackedEntry?.repo, version: basename(versionDir) })
      // Auto-delete outdated backend versions in the same fork+type folder.
      // Runs immediately after extraction so old versions are cleaned up
      // before the frontend re-reads the installed backends list.
      const cleanup = await cleanupOldBackendVersions(opts.backendKey, backendType, versionHint)
      if (cleanup.deleted.length > 0) {
        // Broadcast so any open windows refresh their backend list.
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: cleanup.deleted })
        })
      }
      try { unlinkSync(archivePath) } catch (e) { console.error('Failed to cleanup temp file', e) }
      q.resolve({ success: true, path: versionDir, deletedOld: cleanup.deleted })
    } catch (err) {
      try { unlinkSync(archivePath) } catch (e) { console.error('Failed to cleanup temp file', e) }
      q.resolve({ success: false, error: String(err) })
    } finally {
      // Terminal event: tells the renderer to drop this download's progress
      // entry whatever the outcome. Not every download is started by a
      // renderer call that waits on it and clears the entry afterwards (the
      // "Update all" button and auto-update run entirely here), and without
      // this their last event, 'extracting', would stay on screen forever.
      sendDownloadProgress(sender, { percent: 100, phase: 'done', trackedId: opts.trackedId || null, assetName: opts.assetName })
      cancelBackendDl = null
      activeDownloadTrackedId = null
      activeDownloadAssetName = null
    }
  }

  // Drains the queue one item at a time. Safe to call whenever the queue
  // might have grown or the active slot might have just freed up --
  // re-entrant calls while a download is already running are a no-op.
  async function processDownloadQueue(): Promise<void> {
    if (cancelBackendDl !== null || activeDownloadTrackedId !== null) return
    const next = downloadQueue.shift()
    if (!next) return
    broadcastQueuePositions()
    await runQueuedDownload(next)
    processDownloadQueue()
  }

  // ----- Source builds -----
  // One compile at a time: it saturates every core. Builds run beside the
  // binary downloads and git engine updates, which never wait for it. Progress
  // goes out on the download-progress channel as (trackedId, "build:<type>").
  interface QueuedBuild {
    trackedId: string
    type: string
    extraArgs: string[]
    // Started by a person (a build button) rather than by Update all or the
    // startup auto-update: only then may it install or update build tools,
    // which can ask for administrator rights.
    userInitiated: boolean
    installTools: boolean
    gpuTarget?: string
    pull?: boolean
    // The engines folder to build into; the main one when not given.
    rootDir?: string
    sender: Electron.WebContents
    resolve: (result: { success: boolean; path?: string; error?: string }) => void
  }
  const buildQueue: QueuedBuild[] = []
  let activeBuild: { trackedId: string; type: string; abort: AbortController } | null = null

  function sendBuildProgress(sender: Electron.WebContents, trackedId: string, type: string, phase: BuildPhase | 'queued' | 'done', percent: number, queuePosition?: number) {
    sendDownloadProgress(sender, { percent, phase, trackedId, assetName: `build:${type}`, queuePosition })
  }
  function broadcastBuildQueue(): void {
    buildQueue.forEach((q, i) => sendBuildProgress(q.sender, q.trackedId, q.type, 'queued', 0, i + 1))
  }
  function isBuildPending(trackedId: string, type: string): boolean {
    return (activeBuild?.trackedId === trackedId && activeBuild.type === type)
      || buildQueue.some(q => q.trackedId === trackedId && q.type === type)
  }

  async function toolsContext(gpuTarget?: string, type?: string): Promise<ToolsContext> {
    const s = await loadSettings()
    return { rootDir: await resolveMainBackendFolder(), gpuTarget, cudaSeries: type ? cudaTypeVersion(type) : undefined, rocmChannel: s.rocmChannel === 'nightly' ? 'nightly' : 'stable', rocmSource: s.rocmSource === 'pip' ? 'pip' : 'tarball' }
  }

  function enqueueBuild(sender: Electron.WebContents, job: { trackedId: string; type: string; extraArgs: string[]; userInitiated?: boolean; installTools?: boolean; gpuTarget?: string; pull?: boolean; rootDir?: string }) {
    return new Promise<{ success: boolean; path?: string; error?: string }>(resolve => {
      if (isBuildPending(job.trackedId, job.type)) return resolve({ success: false, error: 'This build is already running or queued.' })
      buildQueue.push({ ...job, userInitiated: !!job.userInitiated, installTools: !!job.installTools, sender, resolve })
      broadcastBuildQueue()
      void processBuildQueue()
    })
  }

  async function runQueuedBuild(q: QueuedBuild): Promise<void> {
    // Claimed before the first await so a second pass through the queue cannot
    // start another compile.
    const abort = new AbortController()
    activeBuild = { trackedId: q.trackedId, type: q.type, abort }
    const send = (name: string) => (line: string, app?: boolean) => {
      sendServerLog({ id: buildLogId(q.trackedId, q.type), name, stream: app ? 'app' : 'stdout', line, ts: Date.now() })
    }
    try {
      const t = (await loadSettings()).trackedBackends.find(x => x.id === q.trackedId)
      if (!t || t.kind === 'git') return q.resolve({ success: false, error: 'This engine cannot be built from source.' })
      const log = send(`Build: ${t.name} (${q.type})`)
      log(`Build started: ${t.repo}${t.branch ? ` (${t.branch})` : ''}, ${q.type}`, true)
      const killTree = (proc: import('child_process').ChildProcess) => killProcessTree(proc)
      if (q.userInitiated) {
        sendBuildProgress(q.sender, q.trackedId, q.type, 'tools', 0)
        const toolsError = await prepareBuildTools(
          q.type,
          { install: q.installTools, update: (await loadSettings()).autoUpdateBuildTools !== false },
          { log, killTree, signal: abort.signal, progress: percent => sendBuildProgress(q.sender, q.trackedId, q.type, 'tools', percent) },
          await toolsContext(q.gpuTarget, q.type)
        )
        buildToolsCache.clear()
        invalidateBuildToolsCaches()
        void syncBuildToolsPath()
        if (abort.signal.aborted) return q.resolve({ success: false, error: 'Cancelled' })
        if (toolsError) {
          log(`Build failed: ${toolsError}`, true)
          return q.resolve({ success: false, error: toolsError })
        }
      }
      sendBuildProgress(q.sender, q.trackedId, q.type, 'cloning', 0)
      const rootDir = q.rootDir ?? await resolveMainBackendFolder()
      // A ROCm SDK the app downloaded for this GPU's family is used for the build.
      const family = q.type === 'rocm' && q.gpuTarget ? rocmGpu(q.gpuTarget)?.family : undefined
      // The SDK the app downloaded for this GPU's family, else a usable one already on the machine.
      const rocmRoot = q.type === 'rocm'
        ? (family ? findInstalledRocm(rootDir, family, (await toolsContext()).rocmSource)?.root : undefined) ?? (await detectToolchain()).hipRoot ?? undefined
        : undefined
      const res = await buildFromSource(
        { repo: t.repo, branch: t.branch, folderName: t.folderName, type: q.type, extraArgs: q.extraArgs, gpuTarget: q.gpuTarget, rocmRoot, cudaRoot: isCudaType(q.type) ? findCudaRoot(cudaTypeVersion(q.type))?.root : undefined, pull: q.pull, rootDir },
        {
          log,
          progress: (phase, percent) => sendBuildProgress(q.sender, q.trackedId, q.type, phase, percent),
          killTree,
          signal: abort.signal,
          mayRemove: await engineDeletionGuard()
        }
      )
      log(res.ok ? `Build finished: ${res.version}` : res.cancelled ? 'Build cancelled.' : `Build failed: ${res.error}`, true)
      if (res.ok) {
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] })
        })
      }
      q.resolve(res.ok ? { success: true, path: res.versionDir } : { success: false, error: res.error })
    } catch (err) {
      q.resolve({ success: false, error: String((err as Error)?.message || err) })
    } finally {
      // Terminal event, as for downloads: drops the progress entry whatever
      // the outcome.
      sendBuildProgress(q.sender, q.trackedId, q.type, 'done', 100)
      activeBuild = null
    }
  }

  async function processBuildQueue(): Promise<void> {
    if (activeBuild) return
    const next = buildQueue.shift()
    if (!next) return
    broadcastBuildQueue()
    await runQueuedBuild(next)
    void processBuildQueue()
  }

  ipcMain.handle('build-from-source', (event, opts: { trackedId: string; type: string; extraArgs?: string; installTools?: boolean; gpuTarget?: string; pull?: boolean }) => {
    if (!sourceBuildType(opts?.type)) return Promise.resolve({ success: false, error: `Unknown build type "${opts?.type}".` })
    const parsed = splitBuildArgs(opts.extraArgs || '')
    if ('error' in parsed) return Promise.resolve({ success: false, error: parsed.error })
    return enqueueBuild(event.sender, { trackedId: opts.trackedId, type: opts.type, extraArgs: parsed.args, userInitiated: true, installTools: !!opts.installTools, gpuTarget: opts.gpuTarget, pull: opts.pull })
  })
  // A queued build is just removed from the queue; the running one is killed.
  ipcMain.handle('cancel-source-build', (_e, trackedId: string, type: string) => {
    const idx = buildQueue.findIndex(q => q.trackedId === trackedId && q.type === type)
    if (idx !== -1) {
      const [removed] = buildQueue.splice(idx, 1)
      sendBuildProgress(removed.sender, trackedId, type, 'done', 0)
      removed.resolve({ success: false, error: 'Cancelled' })
      broadcastBuildQueue()
    } else if (activeBuild?.trackedId === trackedId && activeBuild.type === type) {
      activeBuild.abort.abort()
    }
    return { success: true }
  })
  // What the tools a build of this type needs look like. Asking the package
  // manager about updates takes a moment, so an answer is reused briefly.
  const buildToolsCache = new Map<string, { at: number; status: ToolsPlanStatus }>()
  const buildToolsPending = new Map<string, Promise<ToolsPlanStatus>>()
  ipcMain.handle('get-build-tools-plan', async (_e, type: string, gpuTarget?: string) => {
    if (!sourceBuildType(type)) return null
    const key = `${type}|${gpuTarget ?? ''}`
    const hit = buildToolsCache.get(key)
    if (hit && Date.now() - hit.at < 60_000) return hit.status
    // Cards that ask for the same thing at the same moment share one answer.
    const pending = buildToolsPending.get(key)
    if (pending) return pending
    const work = (async () => {
      const status = await buildToolsStatus(type, await toolsContext(gpuTarget, type))
      buildToolsCache.set(key, { at: Date.now(), status })
      return status
    })().finally(() => buildToolsPending.delete(key))
    buildToolsPending.set(key, work)
    return work
  })
  // The AMD GPUs this machine reports, matched to ROCm targets.
  async function detectedAmdGpus(): Promise<{ name: string; gfx: string | null }[]> {
    const detected: { name: string; gfx: string | null }[] = []
    try {
      const si = (await import('systeminformation')).default
      const g = await si.graphics()
      for (const c of g.controllers || []) {
        const name = `${c.vendor || ''} ${c.model || ''}`.trim()
        if (/amd|advanced micro|radeon|ati/i.test(name)) detected.push({ name, gfx: gfxForGpuName(name) })
      }
    } catch { /* detection is a convenience; the list can be used by hand */ }
    return detected
  }
  // The GPUs this machine reports, matched to ROCm targets, and every target
  // that can be chosen by hand.
  ipcMain.handle('get-gpu-scores', async (): Promise<GpuScores> => {
    const smi = (query: string) => new Promise<string[]>(resolve => {
      exec(`nvidia-smi --query-gpu=${query} --format=csv,noheader`, { timeout: 5000 }, (err, stdout) => {
        resolve(err ? [] : stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean))
      })
    })
    // Old drivers reject the compute_cap query but still list their cards.
    const caps = await smi('compute_cap')
    const nvidia = caps.length ? caps : await smi('name')
    return {
      cuda: Math.max(0, ...nvidia.map(cudaScore)),
      rocm: Math.max(0, ...(await detectedAmdGpus()).map(g => rocmScore(g.gfx)))
    }
  })
  ipcMain.handle('get-rocm-gpus', async () => ({ detected: await detectedAmdGpus(), gpus: ROCM_GPUS }))
  let installingTools = false
  ipcMain.handle('install-build-tools', async (_e, opts: { type: string; mode: 'install' | 'update'; gpuTarget?: string }) => {
    if (!sourceBuildType(opts?.type)) return { success: false, error: `Unknown build type "${opts?.type}".` }
    if (installingTools) return { success: false, error: 'Build tools are already being installed.' }
    installingTools = true
    const abort = new AbortController()
    const log = (line: string, app?: boolean) => {
      sendServerLog({ id: BUILD_TOOLS_LOG_ID, name: 'Build tools', stream: app ? 'app' : 'stdout', line, ts: Date.now() })
    }
    try {
      const ctx = await toolsContext(opts.gpuTarget, opts.type)
      const status = await buildToolsStatus(opts.type, ctx)
      const wanted = status.tools.filter(t => opts.mode === 'install' ? !t.present : t.present && t.outdated).map(t => t.id)
      if (!wanted.length) return { success: true }
      log(`${opts.mode === 'install' ? 'Installing' : 'Updating'}: ${wanted.join(', ')}`, true)
      const res = await installBuildTools(wanted, opts.mode, { log, killTree: proc => killProcessTree(proc), signal: abort.signal }, ctx)
      log(res.ok ? 'Build tools are ready.' : `Failed: ${res.error}`, true)
      return res.ok ? { success: true } : { success: false, error: res.error }
    } finally {
      installingTools = false
      buildToolsCache.clear()
      invalidateBuildToolsCaches()
      void syncBuildToolsPath()
    }
  })

  // ----- Engines installed from a card's source and install steps -----
  // Runs are keyed by tracker entry id, or by `card:<id>` for a card with
  // install steps and no repository (it has no tracker entry). Output goes to
  // the Logs view; the run shows as busy through 'engine-update-state'.
  const cardInstalls = new Map<string, AbortController>()
  const sendAll = (channel: string, payload: unknown) => BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send(channel, payload) })
  async function runCardInstall(
    key: string, name: string, card: EngineCard,
    where: { folder?: string; source?: { repo: string; branch?: string }; pull?: boolean; instance?: { dest: string; copyFrom?: string }; rootDir?: string; installTools?: boolean } = {}
  ): Promise<{ success: boolean; path?: string; error?: string }> {
    if (cardInstalls.has(key)) return { success: false, error: 'Already running' }
    if (!cardSupportsPlatform(card, process.platform)) return { success: false, error: cardUnsupportedMessage(card) }
    if ((where.source ?? card.source) && !(await gitAvailable())) return { success: false, error: 'git was not found. Install git and make sure it is on PATH.' }
    const ac = new AbortController()
    cardInstalls.set(key, ac)
    sendAll('engine-update-state', { trackedId: key, busy: true })
    const log = (line: string, app?: boolean) => sendServerLog({ id: buildLogId(key, 'install'), name: `Install: ${name}`, stream: app ? 'app' : 'stdout', line, ts: Date.now() })
    try {
      const enginesFolder = where.rootDir ?? await resolveMainBackendFolder()
      const { installTools = false, ...installWhere } = where
      const ctx = await toolsContext()
      const toolchain = await detectToolchain()
      const missingTools = (card.install?.tools ?? []).filter(t => !toolPresent(toolchain, t, ctx))
      if (missingTools.length > 0) {
        const labels = missingTools.map(t => TOOL_LABELS[t]).join(', ')
        if (!installTools) {
          const error = `${card.label} needs ${labels}. Install the missing build dependencies and try again.`
          log(error, true)
          return { success: false, error }
        }
        log(`Installing missing build dependencies: ${labels}`, true)
        const res = await installBuildTools(missingTools, 'install', { log, killTree: (proc) => killProcessTree(proc), signal: ac.signal }, ctx)
        if (!res.ok) {
          const error = res.error ?? 'Installing the build dependencies failed.'
          log(error, true)
          return { success: false, error }
        }
      }
      // An engine built with SDKs is built with them on the PATH, whether or not the PATH of the app has them.
      const sdks: ReturnType<typeof cardSdk>[] = []
      for (const kind of cardSdkKinds(card.engine.sdk)) {
        const prepared = await prepareCardSdk(kind, cardSdkMin(card.engine.sdkMin, kind), await resolveMainBackendFolder(), { log, killTree: (proc) => killProcessTree(proc), signal: ac.signal }, {
          rocmGpuTarget: async () => (await detectedAmdGpus()).find(g => g.gfx)?.gfx ?? null,
          rocmChannel: ctx.rocmChannel,
          rocmSource: ctx.rocmSource
        })
        if (prepared.error) {
          log(prepared.error === 'Cancelled' ? 'Install cancelled.' : `Install failed: ${prepared.error}`, true)
          return { success: false, error: prepared.error }
        }
        sdks.push(prepared.sdk)
        log(cardSdkNote(prepared.sdk), true)
        // "Add build tools to PATH" publishes the newest SDK's path; one downloaded
        // here changes it, and a running install does not get another sync until the
        // next tool install or app start.
        if (prepared.sdk.root) void syncBuildToolsPath()
      }
      const r = await installCardEngine(card, enginesFolder, { log, killTree: (proc) => killProcessTree(proc), signal: ac.signal }, { ...installWhere, env: mergeCardSdks(sdks).buildEnv })
      if (!r.ok) log(r.error === 'Cancelled' ? 'Install cancelled.' : `Install failed: ${r.error}`, true)
      if (r.ok) {
        // This build is the engine's newest clone; older clones it leaves behind in
        // the other engines folders go now (see the clone sweep in sweepOldEngineVersions).
        const swept = await sweepOldEngineVersions().catch(() => [] as string[])
        sendAll('engine-cards-changed', null)
        sendAll('backends-changed', { deleted: swept })
      }
      return r.ok ? { success: true, path: r.path } : { success: false, error: r.error }
    } finally {
      cardInstalls.delete(key)
      sendAll('engine-update-state', { trackedId: key, busy: false })
    }
  }
  const isCardGit = (t: TrackedBackend): boolean => t.kind === 'git' && !isBuiltinEngine(engineOf(t))
  const isStrataGit = (t: TrackedBackend): boolean => t.kind === 'git' && engineOf(t) === 'strata'
  function isCardEngineRunning(engine: EngineId): boolean {
    for (const r of runningProcesses.values()) if (r.engine === engine) return true
    return false
  }
  async function runCardEntryInstall(t: TrackedBackend, pull = true, rootDir?: string, installTools = false): Promise<{ success: boolean; path?: string; error?: string }> {
    const card = engineCardOf(engineOf(t))
    if (!card) return { success: false, error: `The engine card "${engineOf(t)}" is not loaded.` }
    return runCardInstall(t.id, t.name, card, { folder: t.folderName, source: { repo: t.repo, branch: t.branch }, pull, instance: await cardInstallInstance(t, card, rootDir), rootDir, installTools })
  }
  ipcMain.handle('install-card-engine', async (_e, cardId: string) => {
    const card = engineCardOf(cardId)
    if (!card) return { success: false, error: `The engine card \"${cardId}\" is not loaded.` }
    return runCardInstall(`card:${card.id}`, card.label, card, { installTools: true })
  })
  ipcMain.handle('cancel-card-install', (_e, key: string) => { cardInstalls.get(key)?.abort(); return { success: true } })

  // ----- Git-installed engines (Strata) -----
  // The clone of a git engine for this OS: a folder under <root>/<folderName>/ that
  // has the engine's marker files and was made on this system (an engines folder
  // can be shared with another OS, which has an instance of its own).
  // The clones of a card engine in a folder of the engines folder, each with the OS that made it.
  const cardCloneInstances = (forkDir: string) => gitEngineInstances(forkDir, dir => existsSync(join(dir, '.git')))

  // Where a card engine is installed: its clone, which for a per-OS engine is the one of this
  // OS, made from the clone another OS left when there is one.
  async function cardInstallInstance(t: TrackedBackend, card: EngineCard, rootDir?: string): Promise<{ dest: string; copyFrom?: string } | undefined> {
    if (!card.source?.perOs) return undefined
    const repoName = nameOfRepo(t.repo)
    for (const root of rootDir ? [{ dir: rootDir }] : await mainFirstBackendRoots()) {
      const forkDir = engineDir(root.dir, t.folderName)
      const instances = cardCloneInstances(forkDir)
      const own = instanceForOs(instances)
      if (own) return { dest: own.path }
      const source = instanceToCopy(instances)
      if (source) return { dest: join(forkDir, instanceNameFor(forkDir, repoName)), copyFrom: source.path }
    }
    return { dest: join(engineDir(rootDir ?? await resolveMainBackendFolder(), t.folderName), repoName) }
  }

  async function findGitEngineClone(tracked: TrackedBackend): Promise<string | null> {
    if (isCardGit(tracked)) {
      const perOs = !!engineCardOf(engineOf(tracked))?.source?.perOs
      for (const root of await mainFirstBackendRoots()) {
        const instances = cardCloneInstances(engineDir(root.dir, tracked.folderName))
        // A per-OS engine has a clone for each system; this one's is the one in use.
        const found = perOs ? instanceForOs(instances) : instances[0]
        if (found) return found.path
      }
      return null
    }
    for (const root of await mainFirstBackendRoots()) {
      const found = instanceForOs(gitEngineInstances(engineDir(root.dir, tracked.folderName)))
      if (found) return found.path
    }
    return null
  }

  // Makes this OS's instance of a git engine: from the instance another OS left in
  // the engines folder when there is one (a local copy, nothing fetched, and the
  // environment and build output of the other system stay behind), else cloned.
  async function markCloneInstall(dest: string, repo: string): Promise<void> {
    try { await writeInstallMarker(dest, { via: 'clone', repo, version: await gitVersionLabel(dest), commit: readHeadCommit(dest) }) } catch { /* the install still works, it is just not marked */ }
  }
  async function createGitEngineInstance(t: TrackedBackend, rootDir?: string): Promise<{ success: boolean; path?: string; error?: string; copiedFrom?: string }> {
    if (!(await gitAvailable())) return { success: false, error: 'git was not found. Install git and make sure it is on PATH.' }
    const repoName = nameOfRepo(t.repo)
    for (const root of rootDir ? [{ dir: rootDir }] : await backendRoots()) {
      const forkDir = engineDir(root.dir, t.folderName)
      const instances = gitEngineInstances(forkDir)
      if (instanceForOs(instances)) return { success: false, error: 'Already installed' }
      const source = instanceToCopy(instances)
      if (!source) continue
      const dest = join(forkDir, instanceNameFor(forkDir, repoName))
      const r = await cloneGitEngineFrom(source.path, dest, t.repo)
      if (r.ok) await markCloneInstall(dest, t.repo)
      return r.ok ? { success: true, path: dest, copiedFrom: source.path } : { success: false, error: r.error }
    }
    const dest = join(engineDir(rootDir ?? await resolveMainBackendFolder(), t.folderName), repoName)
    mkdirSync(dirname(dest), { recursive: true })
    const r = await cloneGitEngine(t.repo, dest, t.branch)
    if (r.ok) await markCloneInstall(dest, t.repo)
    return r.ok ? { success: true, path: dest } : { success: false, error: r.error }
  }

  function isEngineRunningFrom(cloneDir: string): boolean {
    for (const r of runningProcesses.values()) if (r.cloneDir === cloneDir) return true
    return false
  }

  // A card engine's update state is its branch tip against the clone's commit.
  async function cardGitStatus(tracked: TrackedBackend): Promise<GitEngineStatus> {
    const clone = await findGitEngineClone(tracked)
    const card = engineCardOf(engineOf(tracked))
    const fsApi = { exists: (p: string) => existsSync(p), list: (p: string) => { try { return readdirSync(p) } catch { return [] } } }
    // A clone whose launcher is not there yet (the build failed or was cancelled) is not an install.
    const built = !!(clone && card && findLauncher(clone, cardLauncherCandidates(card, process.platform), fsApi))
    const status: GitEngineStatus = {
      trackedId: tracked.id, folderName: tracked.folderName, installed: built,
      localVersion: null, latestTag: null, updateAvailable: false
    }
    const remote = await remoteBranchCommit(tracked.repo, tracked.branch)
    if (remote.error && !remote.commit) status.error = remote.error
    status.latestCommit = remote.commit
    if (clone && built) {
      status.localVersion = await gitEngineVersionLabel(clone)
      const head = readHeadCommit(clone)
      status.updateAvailable = !!(remote.commit && head && remote.commit !== head)
    }
    return status
  }

  // Update state by release tag: an update exists when the newest tag on the
  // remote is newer than the tag the clone is based on.
  async function gitEngineStatus(tracked: TrackedBackend): Promise<GitEngineStatus> {
    if (isCardGit(tracked)) return cardGitStatus(tracked)
    const clone = await findGitEngineClone(tracked)
    const status: GitEngineStatus = {
      trackedId: tracked.id, folderName: tracked.folderName, installed: !!clone,
      localVersion: null, latestTag: null, updateAvailable: false
    }
    try {
      const url = githubCloneUrl(tracked.repo)
      if (url) status.latestTag = await latestRemoteTag(url)
    } catch (err: any) {
      status.error = String(err?.message || err)
    }
    if (clone) {
      status.localVersion = await gitEngineVersionLabel(clone)
      const baseTag = baseTagOf(status.localVersion)
      status.updateAvailable = !!(status.latestTag && baseTag && compareTags(status.latestTag, baseTag) > 0)
    }
    return status
  }

  // Build from Source mode: the state is the compiled builds on disk against
  // the tip of the followed branch, not release assets.
  async function fetchSourceStatus(tracked: TrackedBackend, base: TrackedBackendRelease): Promise<TrackedBackendRelease> {
    if (!(await gitAvailable())) return { ...base, error: 'git was not found. Install git and make sure it is on PATH to build from source.' }
    const remote = await remoteBranchCommit(tracked.repo, tracked.branch)
    if (!remote.commit) return { ...base, error: remote.error || 'Could not reach GitHub' }
    const roots = (await backendRoots()).map(r => r.dir)
    // Removals, and folders that could not be removed, go to the Logs view.
    await pruneSupersededBuilds(roots, tracked.folderName, line => {
      sendServerLog({ id: buildLogId(tracked.id, 'cleanup'), name: `Cleanup: ${tracked.name}`, stream: 'app', line, ts: Date.now() })
    }, false, await engineDeletionGuard())
    const builds = scanSourceBuilds(roots, tracked.folderName, remote.commit)
    return {
      ...base,
      // Pruning may have removed a release this build supersedes.
      installedKinds: installedBuildKinds(roots, tracked.folderName),
      tagName: remote.commit.slice(0, 7),
      name: `${remote.branch ?? 'default branch'} @ ${remote.commit.slice(0, 7)}`,
      url: `${repoWebUrl(tracked.repo)}${tracked.branch ? `/${repoHost(tracked.repo) === 'github.com' ? 'tree' : 'src/branch'}/${tracked.branch}` : ''}`,
      isNewer: builds.some(b => b.outdated) ? true : builds.length > 0 ? false : undefined,
      source: { gitAvailable: true, remoteCommit: remote.commit, builds }
    }
  }

  // Whether a tracker entry is a card engine this system is not supported for.
  function isUnsupportedHere(t: TrackedBackend): boolean {
    if (!isCardGit(t)) return false
    const card = engineCardOf(engineOf(t))
    return !!card && !cardSupportsPlatform(card, process.platform)
  }

  // Installs of a card engine that cannot run here, for the tracker to show: clones made by
  // another OS (a per-OS engine) and, where the engine is not supported at all, every install.
  async function cardOtherInstalls(t: TrackedBackend, card: EngineCard): Promise<{ os: string | null; version: string }[]> {
    const unsupported = !cardSupportsPlatform(card, process.platform)
    if (!unsupported && !card.source?.perOs) return []
    const found: { os: string | null; version: string }[] = []
    for (const root of await backendRoots()) {
      const forkDir = engineDir(root.dir, t.folderName)
      for (const clone of cardCloneInstances(forkDir)) {
        if (unsupported || (clone.os && clone.os !== NATIVE_PLATFORM)) found.push({ os: clone.os, version: await gitEngineVersionLabel(clone.path) })
      }
      if (unsupported) {
        try {
          for (const v of readdirSync(join(forkDir, CARD_RELEASE_TYPE), { withFileTypes: true })) {
            if (v.isDirectory() && !v.name.startsWith('.')) found.push({ os: null, version: v.name })
          }
        } catch { /* no downloaded releases */ }
      }
    }
    return found
  }

  // What of a card engine is installed here: a downloaded release (<folder>/release/<tag>/)
  // and/or a clone that has been built.
  async function cardInstalledKinds(t: TrackedBackend): Promise<InstalledBuildKinds> {
    const card = engineCardOf(engineOf(t))
    const kinds: InstalledBuildKinds = { binary: false, source: false }
    if (!card) return kinds
    const candidates = cardLauncherCandidates(card, process.platform)
    const fsApi = { exists: (p: string) => existsSync(p), list: (p: string) => { try { return readdirSync(p) } catch { return [] } } }
    for (const root of await backendRoots()) {
      const forkDir = engineDir(root.dir, t.folderName)
      let entries: import('fs').Dirent[]
      try { entries = readdirSync(forkDir, { withFileTypes: true }) } catch { continue }
      for (const d of entries) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue
        const dir = join(forkDir, d.name)
        if (existsSync(join(dir, BACKEND_TYPE_MARKER))) {
          for (const v of readdirSync(dir, { withFileTypes: true })) {
            if (v.isDirectory() && !v.name.startsWith('.') && findLauncher(join(dir, v.name), candidates, fsApi)) kinds.binary = true
          }
        } else if (existsSync(join(dir, '.git')) && findLauncher(dir, candidates, fsApi)) {
          const owner = card.source?.perOs ? cloneOsOf(dir) : null
          if (!owner || owner === NATIVE_PLATFORM) kinds.source = true
        }
      }
    }
    return kinds
  }

  // The latest release with a download for this machine, by the patterns of the card.
  async function fetchCardRelease(tracked: TrackedBackend, card: EngineCard, base: TrackedBackendRelease): Promise<TrackedBackendRelease> {
    try {
      const releases = await fetchJson(`https://api.github.com/repos/${tracked.repo}/releases?per_page=20`) as any
      if (!Array.isArray(releases)) return { ...base, error: 'Invalid response from GitHub' }
      const assetOf = (rel: any) => pickCardAsset<any>(card, process.platform, rel.assets || [])
      if (releases.filter((r: any) => !r.draft).length === 0) return { ...base, needsSource: 'no-releases' }
      const release = selectLatestRelease<any>(releases, rel => !!assetOf(rel))
      const asset = release ? assetOf(release) : null
      if (!release || !asset) return { ...base, needsSource: 'no-asset' }
      // Downloads are laid out like llama.cpp's: <folder>/<type>/<tag>/, with one type.
      const installed: string[] = []
      for (const root of await backendRoots()) {
        const typeDir = join(engineDir(root.dir, tracked.folderName), CARD_RELEASE_TYPE)
        try {
          for (const v of readdirSync(typeDir, { withFileTypes: true })) {
            if (v.isDirectory() && !v.name.startsWith('.')) installed.push(v.name)
          }
        } catch { /* nothing downloaded */ }
      }
      let status: 'not-installed' | 'installed' | 'outdated' = installed.length === 0 ? 'not-installed' : 'outdated'
      for (const v of installed) {
        const same = v === release.tag_name || (isComparableBackendVersion(v) && isComparableBackendVersion(release.tag_name) && compareBackendVersions(v, release.tag_name) >= 0)
        if (same) { status = 'installed'; break }
      }
      return {
        ...base,
        tagName: release.tag_name,
        name: release.name || release.tag_name,
        url: release.html_url,
        publishedAt: release.published_at,
        isNewer: status === 'outdated' ? true : status === 'installed' ? false : undefined,
        assets: [{ name: asset.name, downloadUrl: asset.browser_download_url, size: asset.size, type: CARD_RELEASE_TYPE, status }]
      }
    } catch (err) {
      return { ...base, error: String(err) }
    }
  }

  // The newest result of each engine's update check. Update notices reach renderers as
  // events, which only arrive at renderers that were already listening when the check ran;
  // a late one (a web browser signed in after the startup check) reads this instead.
  const trackerResults = new Map<string, TrackedBackendRelease>()

  // Remembers what the tracker found to be newest, so installs can be called old
  // later without another check (see resolveVariants).
  async function fetchTrackedRelease(tracked: TrackedBackend): Promise<TrackedBackendRelease> {
    const r = await fetchTrackedReleaseRaw(tracked)
    trackerResults.set(tracked.id, r)
    try {
      const info: LatestInfo = r.git
        ? { tag: r.git.latestTag, commit: r.git.latestCommit ?? null }
        : r.source ? { tag: null, commit: r.source.remoteCommit ?? null }
        : { tag: 'error' in r || r.unsupportedOs !== undefined || r.needsSource ? null : (r.tagName || null), commit: null }
      if (info.tag || info.commit) {
        const s = await loadSettings()
        const before = s.engineLatest?.[tracked.folderName]
        if (before?.tag !== info.tag || before?.commit !== info.commit) {
          s.engineLatest = { ...(s.engineLatest ?? {}), [tracked.folderName]: info }
          await saveSettings(s)
          BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
        }
      }
    } catch { /* the label is a convenience */ }
    return r
  }
  async function fetchTrackedReleaseRaw(tracked: TrackedBackend): Promise<TrackedBackendRelease> {
    const base: TrackedBackendRelease = {
      trackedId: tracked.id,
      folderName: tracked.folderName,
      tagName: '', name: tracked.name, url: '', publishedAt: '',
      isNewer: undefined, assets: []
    }
    if (isCardGit(tracked)) {
      const card = engineCardOf(engineOf(tracked))
      if (card) {
        const others = await cardOtherInstalls(tracked, card)
        if (others.length > 0) base.otherInstalls = others
        // Nothing to check or offer for an engine this system does not run.
        if (!cardSupportsPlatform(card, process.platform)) return { ...base, unsupportedOs: cardPlatformsLabel(card) ?? '' }
      }
      if (card?.release) {
        base.installedKinds = await cardInstalledKinds(tracked)
        if (installModeOf(await loadSettings(), tracked) === 'binary') return fetchCardRelease(tracked, card, base)
      }
    }
    if (tracked.kind === 'git') {
      const git = await gitEngineStatus(tracked)
      return {
        ...base,
        tagName: git.latestTag || '',
        url: `https://github.com/${tracked.repo}/releases`,
        isNewer: git.installed ? git.updateAvailable : undefined,
        // Callers test `'error' in result`, so the key must be absent (not
        // undefined) on success.
        ...(git.error && !git.latestTag ? { error: git.error } : {}),
        git,
        ...(base.installedKinds ? { installedKinds: base.installedKinds } : {}),
        ...(base.otherInstalls ? { otherInstalls: base.otherInstalls } : {})
      }
    }
    base.installedKinds = installedBuildKinds((await backendRoots()).map(r => r.dir), tracked.folderName)
    const settings = await loadSettings()
    if (installModeOf(settings, tracked) === 'source') return fetchSourceStatus(tracked, base)
    // Release binaries are not per branch, so a branch entry can only be built.
    if (tracked.branch) return { ...base, needsSource: 'branch' }
    try {
      const arch = process.arch
      function platformAssetsFor(rel: any): any[] {
        return (rel.assets || []).filter((a: any) => assetMatchesHost(a.name, process.platform, arch))
      }
      const releases = await fetchJson(`https://api.github.com/repos/${tracked.repo}/releases?per_page=20`) as any
      if (!Array.isArray(releases)) return { ...base, error: 'Invalid response from GitHub' }
      if (releases.length === 0) return { ...base, needsSource: 'no-releases' }
      const release = selectLatestRelease<any>(releases, rel => platformAssetsFor(rel).length > 0)
      if (!release) return { ...base, needsSource: 'no-releases' }
      const platformAssets = platformAssetsFor(release)
      // Per-asset install status: each asset represents a distinct GPU-
      // runtime variant (see extractBackendTypeFromAssetName), installed
      // independently under <folderName>/<type>/<version>/. "Outdated" only
      // applies to a variant that's ALREADY installed -- a variant the user
      // never downloaded is "not-installed", not "outdated".
      const roots = await backendRoots()
      function installedVersionsForType(type: string): string[] {
        const versions: string[] = []
        for (const root of roots) {
          const typeDir = join(engineDir(root.dir, tracked.folderName), type)
          if (!existsSync(typeDir)) continue
          try {
            for (const v of readdirSync(typeDir, { withFileTypes: true })) {
              if (v.isDirectory() && !v.name.startsWith('.staging-') && !isSourceBuildDir(join(typeDir, v.name)) && platformOfBuildDir(join(typeDir, v.name)) === NATIVE_PLATFORM) versions.push(v.name)
            }
          } catch { /* ignore */ }
        }
        return versions
      }
      const assets = platformAssets.map((a: any) => {
        const type = extractBackendTypeFromAssetName(a.name)
        const installed = installedVersionsForType(type)
        let status: 'not-installed' | 'installed' | 'outdated' = 'not-installed'
        for (const v of installed) {
          if (v === release.tag_name || compareBackendVersions(v, release.tag_name) >= 0) { status = 'installed'; break }
          status = 'outdated'
        }
        return { name: a.name, downloadUrl: a.browser_download_url, size: a.size, type, status }
      })
      // Row-level summary: an update exists if at least one ALREADY-
      // installed variant is outdated; up to date if at least one is
      // installed and none are outdated; undefined (neither badge) if
      // nothing for this backend is installed at all yet.
      const isNewer = assets.some(a => a.status === 'outdated')
        ? true
        : assets.some(a => a.status === 'installed') ? false : undefined
      // Builds for another OS sitting in the same folders: listed so they can
      // be seen and removed, never counted as installed for this machine.
      const otherPlatform: InstalledOtherPlatform[] = []
      for (const root of roots) {
        const forkDir = engineDir(root.dir, tracked.folderName)
        let typeEntries: import('fs').Dirent[]
        try { typeEntries = readdirSync(forkDir, { withFileTypes: true }) } catch { continue }
        for (const t of typeEntries) {
          const typeDir = join(forkDir, t.name)
          if (!t.isDirectory() || !existsSync(join(typeDir, BACKEND_TYPE_MARKER))) continue
          let versionEntries: import('fs').Dirent[]
          try { versionEntries = readdirSync(typeDir, { withFileTypes: true }) } catch { continue }
          for (const v of versionEntries) {
            if (!v.isDirectory() || v.name.startsWith('.staging-')) continue
            const platform = platformOfBuildDir(join(typeDir, v.name))
            if (platform !== NATIVE_PLATFORM) otherPlatform.push({ type: t.name, version: v.name, platform })
          }
        }
      }
      return {
        ...base,
        tagName: release.tag_name,
        name: release.name || release.tag_name,
        url: release.html_url,
        publishedAt: release.published_at,
        isNewer,
        assets,
        otherPlatform
      }
    } catch (err) {
      return { ...base, error: String(err) }
    }
  }

  // Legacy single check (kept for backward compat with UpdateBanner / Titlebar).
  ipcMain.handle('check-updates', async () => {
    const s = await loadSettings()
    const llamaCpp = s.trackedBackends.find(t => t.id === 'llama-cpp') || s.trackedBackends[0]
    if (!llamaCpp) return { error: 'No tracked backends' }
    const r = await fetchTrackedRelease(llamaCpp)
    const { trackedId, folderName, ...rest } = r
    return rest as ReleaseInfo
  })

  // Global check across ALL tracked backends.
  ipcMain.handle('check-all-backends', async () => {
    const s = await loadSettings()
    const results = await Promise.all(s.trackedBackends.map(t => fetchTrackedRelease(t)))
    if (s.autoUpdateTrackedEngines && results.some(isOutdatedRelease)) autoUpdateOutdated().catch(() => {})
    return { results }
  })

  // Download a specific tracked backend release into <mainBackendFolder>/<folderName>/<version>/.
  // Queues behind any download already in progress instead of rejecting --
  // the promise only resolves once this one has actually run.
  ipcMain.handle('download-release', (event, opts: {
    url: string
    version: string
    assetName: string
    backendKey: string
    trackedId?: string
  }) => {
    return new Promise<{ success: boolean; path?: string; error?: string; deletedOld?: string[] }>(resolve => {
      downloadQueue.push({ opts, sender: event.sender, resolve })
      broadcastQueuePositions()
      processDownloadQueue()
    })
  })
  // Cancels the currently-running download, or -- when trackedId (and, when
  // given, assetName) matches a still-queued item -- just removes that item
  // from the queue without touching whatever else is active/queued. A
  // single tracked backend can have several of its own variants queued at
  // once, so assetName disambiguates which one to cancel; omitting it
  // cancels whichever one for that trackedId is actively downloading.
  ipcMain.handle('cancel-backend-download', (_e, trackedId?: string, assetName?: string) => {
    if (trackedId) {
      const idx = downloadQueue.findIndex(q => q.opts.trackedId === trackedId && (!assetName || q.opts.assetName === assetName))
      if (idx !== -1) {
        const [removed] = downloadQueue.splice(idx, 1)
        sendDownloadProgress(removed.sender, { percent: 0, phase: 'done', trackedId: removed.opts.trackedId || null, assetName: removed.opts.assetName })
        removed.resolve({ success: false, error: 'Cancelled' })
        broadcastQueuePositions()
        return { success: true }
      }
      // Not queued -- only actually cancel the active download if it's the
      // one being asked about (same trackedId, and same assetName if given).
      if (activeDownloadTrackedId !== trackedId) return { success: true }
      if (assetName && activeDownloadAssetName !== assetName) return { success: true }
    }
    if (cancelBackendDl) { cancelBackendDl(); cancelBackendDl = null }
    activeDownloadTrackedId = null
    activeDownloadAssetName = null
    return { success: true }
  })

  // Re-checks a single tracked backend (used right after a download
  // completes, so that row's "New version available" badge clears without
  // re-checking every OTHER tracked backend too via check-all-backends).
  ipcMain.handle('check-tracked-backend', async (_e, trackedId: string) => {
    const s = await loadSettings()
    const t = s.trackedBackends.find(x => x.id === trackedId)
    if (!t) return { error: 'Not tracked' }
    const r = await fetchTrackedRelease(t)
    if (s.autoUpdateTrackedEngines && isOutdatedRelease(r)) autoUpdateOutdated().catch(() => {})
    return r
  })

  // For renderers that mount after the startup check has already broadcast its results.
  ipcMain.handle('tracker-results', () => [...trackerResults.values()])

  // Git engines are pulled in parallel, so two requests for the same clone
  // (a row's button during Update all) share one pull instead of racing in it.
  // Whoever starts a pull, every window is told, so a row shows it as updating
  // even when it was started by Update all or the startup auto-update.
  const gitUpdatesInFlight = new Map<string, ReturnType<typeof updateGitEngine>>()
  function updateGitEngineOnce(dir: string, trackedId?: string): ReturnType<typeof updateGitEngine> {
    const running = gitUpdatesInFlight.get(dir)
    if (running) return running
    const announce = (busy: boolean) => {
      if (!trackedId) return
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) win.webContents.send('engine-update-state', { trackedId, busy })
      })
    }
    announce(true)
    const run = updateGitEngine(dir).finally(() => { gitUpdatesInFlight.delete(dir); announce(false) })
    gitUpdatesInFlight.set(dir, run)
    return run
  }

  // A launch waits for a build of the same clone: two setups must not run in one folder.
  const strataBuildsInFlight = new Map<string, Promise<unknown>>()
  async function detectedRocmFamily(): Promise<string | undefined> {
    const gfx = (await detectedAmdGpus()).find(g => g.gfx)?.gfx
    return gfx ? rocmGpu(gfx)?.family : undefined
  }
  async function cardRuntimeEnv(card: EngineCard): Promise<Record<string, string>> {
    const kinds = cardSdkKinds(card.engine.sdk)
    if (kinds.length === 0) return {}
    const rootDir = await resolveMainBackendFolder()
    const family = kinds.includes('rocm') ? await detectedRocmFamily() : undefined
    const sdks = kinds.map(kind => cardSdk(kind, rootDir, process.platform, cardSdkMin(card.engine.sdkMin, kind), kind === 'rocm' ? family : undefined))
    return mergeCardSdks(sdks).runtimeEnv
  }
  async function runStrataStep(clone: string, spec: StrataSpawnSpec, log: (line: string) => void): Promise<number | null> {
    let stale = false
    const watched = (line: string) => {
      if (isStaleCmakeLine(line)) stale = true
      log(line)
    }
    const code = await runStep(spec.command, spec.args, spec.options, { log: watched })
    if (code === null || code === 0 || !stale || isEngineRunningFrom(clone)) return code
    const root = resolve(strataSourceDir(clone))
    const dir = resolve(root, 'build-hip')
    if (dirname(dir) !== root || !existsSync(dir)) return code
    log(`CMake's remembered state in ${dir} is out of date. Removing it and retrying the setup ...`)
    try { await fsPromises.rm(dir, { recursive: true, force: true }) } catch (err) {
      log(`Could not remove ${dir}: ${(err as Error).message}`)
      return code
    }
    return runStep(spec.command, spec.args, spec.options, { log: watched })
  }
  async function prepareStrataCheckpoint(opts: {
    cloneDir: string
    args: string[]
    checkpointDir: string | null
    env: NodeJS.ProcessEnv
    family: string
    model: string
    customSource?: string | null
    tags: Record<string, string>
    log: (line: string) => void
  }): Promise<string | null> {
    const src = strataSourceDir(opts.cloneDir)
    const find = () => {
      const direct = opts.customSource ? customRunConfigPath(src, opts.customSource) : runConfigPath(src, opts.tags, opts.family, opts.model)
      if (direct && existsSync(direct)) return direct
      if (opts.customSource || !opts.model) return null
      const suffix = `-${opts.model.toLowerCase()}.json`
      try {
        const matches = readdirSync(src).filter(n => /^strata-.+\.json$/.test(n) && n.endsWith(suffix)).sort()
        return matches.length === 1 ? join(src, matches[0]) : null
      } catch { return null }
    }
    let cfgPath = find()
    if (!cfgPath && opts.checkpointDir) {
      const spec = buildStrataSpawn(opts.cloneDir, [...opts.args, '--no-start'], opts.env)
      if ('error' in spec) return spec.error
      const code = await runStrataStep(opts.cloneDir, spec, opts.log)
      if (code !== 0) return `Strata setup failed while preparing checkpoint storage (exit ${code ?? 'none'})`
      cfgPath = find()
    }
    if (!cfgPath) return opts.checkpointDir ? 'Strata did not write a run config for checkpoint storage' : null
    try {
      const next = withSlotSavePath(readFileSync(cfgPath, 'utf8'), opts.checkpointDir)
      if (!next) return `Strata run config is not valid JSON: ${cfgPath}`
      if (next.changed) writeConfigAtomic(cfgPath, next.text)
    } catch (err) {
      return `Could not update Strata checkpoint storage: ${(err as Error).message}`
    }
    return null
  }
  // The launcher builds Strata too. Give that setup the managed SDK so it does
  // not install a second ROCm when the app already has one for this GPU.
  async function strataSpawnEnv(extraEnv: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
    return strataManagedRocmEnv(await resolveMainBackendFolder(), await detectedRocmFamily(), extraEnv)
  }
  // Strata's launcher builds the engine (its Python environment and compiled parts) as part of a run, so an
  // update that was only pulled stays unbuilt until a Template starts. Setup with --no-start is what a first
  // launch runs beforehand (see prepareDrafting), so it runs now, with the first Strata Template that names a
  // model on this engine. With no such Template the build still happens at the first launch. Never throws;
  // the output goes to the engine's log in the Logs tab.
  async function buildStrataNow(clone: string, t: TrackedBackend): Promise<string | null> {
    const run = buildStrataNowOnce(clone, t)
    strataBuildsInFlight.set(clone, run)
    try { return await run } finally { strataBuildsInFlight.delete(clone) }
  }
  async function buildStrataNowOnce(clone: string, t: TrackedBackend): Promise<string | null> {
    const logId = buildLogId(t.id, 'build')
    const log = (line: string, app?: boolean) => sendServerLog({ id: logId, name: `Build: ${t.name}`, stream: app ? 'app' : 'stdout', line, ts: Date.now() })
    try {
      const template = listTemplatesImpl().find(x =>
        engineOf(x as never) === 'strata' && typeof x.modelPath === 'string' && x.modelPath && existsSync(x.modelPath) &&
        (!x.backendKey || x.backendKey === t.folderName))
      if (!template) return null
      const settings = await loadSettings()
      const strataSettings = settings.strata ?? { pullBeforeLaunch: false, parallelOverride: null, data: { ...DEFAULT_STRATA_DATA } }
      const meta = await getGgufMetadataImpl(template.modelPath)
      const info = strataInfoFor(meta, template.backendKey)
      const args = (template.args || {}) as Record<string, string | number | boolean | null>
      const built = buildStrataArgv({ ...strataLaunchSource(template.modelPath, info, args), family: info?.family, model: info?.model, port: template.serverPort || 8080, args })
      if ('error' in built) return null
      const data = resolveStrataData(strataSettings.data, dirname(dirname(clone)))
      const argv = built.argv.includes('--data-dir') ? built.argv : [...built.argv, '--data-dir', data.dataDir]
      const spawnSpec = buildStrataSpawn(clone, [...argv, '--no-start'], await strataSpawnEnv(data.env))
      if ('error' in spawnSpec) return spawnSpec.error
      log(`Building ${t.name} after the update (setup for "${template.name}", without starting it) ...`, true)
      const code = await runStrataStep(clone, spawnSpec, log)
      if (code === 0) { log('Build finished.', true); return null }
      log(`Build did not finish (exit ${code ?? 'none'}); it is tried again when a Template starts.`, true)
      return `the build after the update did not finish (exit ${code ?? 'none'}), see its log`
    } catch (err) {
      log(`Build skipped: ${(err as Error).message}`, true)
      return null
    }
  }

  // When an engine last finished an update, so a startup check that began
  // earlier does not put its older "update available" result back on screen.
  const engineSettledAt = new Map<string, number>()

  // Brings every installed tracked engine up to its latest release: release
  // engines re-download their outdated variants (never a variant that is not
  // installed), git engines are updated in place unless a model is running
  // from them. Shared by the Settings button and the auto-update switch.
  async function updateTrackedEnginesImpl(sender: Electron.WebContents | null): Promise<{ updated: string[]; errors: string[] }> {
    const s = await loadSettings()
    const updated: string[] = []
    const errors: string[] = []
    // An engine that is done tells the window right away: the backend list is
    // refreshed and that engine alone is re-checked, so its "update available"
    // badge clears at once instead of waiting for the rest of the run.
    const settled = async (t: TrackedBackend) => {
      engineSettledAt.set(t.id, Date.now())
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] })
      })
      try {
        const result = await fetchTrackedRelease(t)
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('backends-checked-silent', { results: [result] })
        })
      } catch {}
    }
    // Two lanes that run at the same time: every git engine is pulled in
    // parallel with the others, and none of them waits for the (one at a
    // time) binary downloads.
    // A card engine that is downloaded (not built) is updated by the other lane, like a llama.cpp binary.
    const downloaded = (t: TrackedBackend) => isCardGit(t) && installModeOf(s, t) === 'binary'
    const gitLane = Promise.all(s.trackedBackends.filter(t => t.kind === 'git' && !downloaded(t) && !isUnsupportedHere(t)).map(async t => {
      const clone = await findGitEngineClone(t)
      if (!clone || isEngineRunningFrom(clone)) return
      const st = await gitEngineStatus(t)
      if (!st.updateAvailable) return
      if (isCardGit(t)) {
        if (isCardEngineRunning(engineOf(t))) return
        const done = await runCardEntryInstall(t)
        if (done.success) updated.push(t.name); else errors.push(`${t.name}: ${done.error}`)
        await settled(t)
        return
      }
      const r = await updateGitEngineOnce(clone, t.id)
      if (r.error) errors.push(`${t.name}: ${r.error}`)
      else if (r.updated) {
        updated.push(t.name)
        void refreshStrataVerdicts()
        const failed = await buildStrataNow(clone, t)
        if (failed) errors.push(`${t.name}: ${failed}`)
      }
      if (r.error || r.updated) await settled(t)
    }))
    const binaryLane = (async () => {
      if (!sender || sender.isDestroyed()) return
      for (const t of s.trackedBackends.filter(x => (x.kind !== 'git' || downloaded(x)) && !isUnsupportedHere(x))) {
        const rel = await fetchTrackedRelease(t)
        // Build from Source mode: rebuild what is behind its branch, with the
        // arguments it was first built with.
        for (const b of rel.source?.builds ?? []) {
          if (!b.outdated) continue
          const res = await enqueueBuild(sender, { trackedId: t.id, type: b.type, extraArgs: b.args, gpuTarget: b.gpuTarget })
          if (res.success) updated.push(`${t.name} (${b.type})`)
          else errors.push(`${t.name}: ${res.error}`)
          await settled(t)
        }
        for (const asset of rel.assets || []) {
          if (asset.status !== 'outdated') continue
          const res = await new Promise<{ success: boolean; error?: string }>(resolve => {
            downloadQueue.push({
              opts: {
                url: asset.downloadUrl,
                version: rel.tagName || asset.name.replace(/\.(zip|tar\.gz|tgz)$/i, ''),
                assetName: asset.name, backendKey: t.folderName, trackedId: t.id
              },
              sender, resolve
            })
            broadcastQueuePositions()
            processDownloadQueue()
          })
          if (res.success) updated.push(`${t.name} (${asset.type || asset.name})`)
          else errors.push(`${t.name}: ${res.error}`)
          await settled(t)
        }
      }
    })()
    await Promise.all([gitLane, binaryLane])
    // Whatever this run made newest also frees what it superseded, including
    // outdated clones in engines folders the tracker no longer updates.
    let swept: string[] = []
    try { swept = await sweepOldEngineVersions() } catch { /* cleanup is never the point of an update */ }
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: swept })
    })
    return { updated, errors }
  }
  // The auto-update switch is honored outside startup too: when the tracker
  // finds engines outdated during a session, the same updater startup and
  // "Update all" use runs right then instead of waiting for the next start.
  // Overlapping requests share one run so a periodic tick and a user's check
  // cannot stack up downloads; the run re-verifies each engine and skips
  // running ones itself.
  function isOutdatedRelease(r: TrackedBackendRelease): boolean {
    return r.isNewer === true || r.git?.updateAvailable === true
  }
  const runAutoUpdate = createAutoUpdateRunner(() => {
    const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
    return updateTrackedEnginesImpl(win ? win.webContents : null)
  })
  function autoUpdateOutdated(): Promise<unknown> {
    return runAutoUpdate()
  }
  ipcMain.handle('update-tracked-engines', (e) => updateTrackedEnginesImpl(e.sender))

  // Installs the newest of a tracker entry without asking anything: a download for a
  // repository that has releases, a build when it has none, a clone for a git engine.
  // `type` picks the backend type (release asset or build type); left out, the one that suits this GPU.
  async function installTrackedEngineImpl(trackedId: string, opts: { type?: string; mode?: 'releases-download' | 'build'; withTools?: boolean; folder?: string } = {}): Promise<{ success: boolean; error?: string; message: string }> {
    const fail = (error: string) => ({ success: false, error, message: error })
    let s = await loadSettings()
    const t = s.trackedBackends.find(x => x.id === trackedId)
    if (!t) return fail('That engine is not in the Engine Tracker.')
    const engine = engineOf(t)
    // Only engines that have a card can be installed and started; anything else would leave a
    // folder nothing can use.
    if (!cardsForEngines().some(c => c.id === engine)) return fail(`No engine card supports ${t.name}, so it cannot be installed.`)
    if (isUnsupportedHere(t)) return fail(cardUnsupportedMessage(engineCardOf(engine)!))
    const notes: string[] = []
    let rootDir: string | undefined
    if (opts.folder?.trim()) {
      const f = await ensureEngineFolder(opts.folder)
      if (!f.success) return fail(f.error ?? 'The folder cannot be used.')
      rootDir = f.dir
      if (f.added) notes.push(`Added ${f.dir} to the engines folders.`)
    }
    const changed = (): void => BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
    if (opts.mode) {
      const can = t.kind !== 'git' || (isCardGit(t) && !!engineCardOf(engine)?.release)
      if (!can) return fail(`${t.name} is installed by cloning its repository; it has no ${opts.mode === 'build' ? 'build' : 'release download'} choice.`)
      await setEngineInstallModeImpl(t.id, opts.mode === 'build' ? 'source' : 'binary')
      s = await loadSettings()
    }
    let mode = installModeOf(s, t)
    // A clone: Strata, and a card engine that is not downloaded.
    if (t.kind === 'git' && !(isCardGit(t) && mode === 'binary')) {
      if (!(await gitAvailable())) {
        if (!opts.withTools) return fail(`${t.name} is installed by cloning its repository and git was not found. Call again with withTools set to install it (this installs software on the machine, and on Linux may ask for a password).`)
        const log = (line: string, app?: boolean): void => sendServerLog({ id: buildLogId(t.id, 'install'), name: `Install: ${t.name}`, stream: app ? 'app' : 'stdout', line, ts: Date.now() })
        log('git was not found. Installing it ...', true)
        const res = await installBuildTools(['git'], 'install', { log, killTree: proc => killProcessTree(proc), signal: new AbortController().signal }, await toolsContext())
        if (!res.ok || !(await gitAvailable())) return fail(res.error ?? 'git was installed but is not visible yet. Restart XLM Studio and try again.')
      }
      if (isCardGit(t)) {
        const done = await runCardEntryInstall(t, true, rootDir, !!opts.withTools)
        changed()
        return done.success ? { success: true, message: [...notes, `${t.name} installed${done.path ? ` at ${done.path}` : ''}.`].join(' ') } : fail(done.error ?? 'Install failed.')
      }
      const r = await createGitEngineInstance(t, rootDir)
      changed()
      if (r.success) void refreshStrataVerdicts()
      return r.success ? { success: true, message: [...notes, `${t.name} installed at ${r.path}.`].join(' ') } : fail(r.error ?? 'Install failed.')
    }
    const sender = BrowserWindow.getAllWindows().find(w => !w.isDestroyed())?.webContents
    if (!sender) return fail('The app window is needed to run installs; it is not open.')
    const rel = await fetchTrackedRelease(t)
    if (rel.error && !rel.assets?.length && !rel.needsSource && !rel.source) return fail(rel.error)
    if (mode === 'binary' && (rel.needsSource || !(rel.assets?.length))) {
      // Nothing to download: a repository with no releases, or none for this system.
      await setEngineInstallModeImpl(t.id, 'source')
      mode = 'source'
      notes.push(`${t.name} has no release for this system, so it was switched to build mode and is being built.`)
    }
    const vendor = (await getVramInfoImpl().catch(() => null))?.vendor ?? null
    if (mode === 'source') {
      const types = sourceBuildTypesFor(process.platform).map(x => x.id)
      const type = opts.type ? matchEngineType(types, opts.type) : pickEngineType(types, vendor, process.platform)
      if (!type) return fail(`"${opts.type}" is not a build type here. Available: ${types.join(', ')}.`)
      // Without withTools a build never installs software, so a machine that lacks the toolchain is told what is missing.
      if (!opts.withTools) {
        const missing = (await buildToolsStatus(type, await toolsContext(undefined, type))).tools.filter(x => !x.present)
        if (missing.length) return fail(`${notes.join(' ')} Building ${type} needs ${missing.map(x => x.label).join(', ')}. Call again with withTools set to install them (this installs software on the machine, and on Linux may ask for a password).`.trim())
      }
      const res = await enqueueBuild(sender, { trackedId: t.id, type, extraArgs: [], userInitiated: true, installTools: !!opts.withTools, rootDir })
      changed()
      if (!res.success) return fail(`${notes.join(' ')} Build of ${type} failed: ${res.error}`.trim())
      return { success: true, message: [...notes, `Built ${t.name} (${type})${res.path ? ` at ${res.path}` : ''}.`].join(' ') }
    }
    const assets = rel.assets ?? []
    const names = assets.map(a => a.type || a.name)
    const chosen = opts.type ? matchEngineType(names, opts.type) : pickEngineType(names, vendor, process.platform)
    const asset = chosen ? assets.find(a => (a.type || a.name) === chosen) : undefined
    if (!asset) return fail(`"${opts.type}" is not offered by ${t.name}. Available: ${names.join(', ')}.`)
    const res = await new Promise<{ success: boolean; error?: string }>(resolve => {
      downloadQueue.push({
        opts: { url: asset.downloadUrl, version: rel.tagName || asset.name.replace(/\.(zip|tar\.gz|tgz)$/i, ''), assetName: asset.name, backendKey: t.folderName, trackedId: t.id, rootDir },
        sender, resolve
      })
      broadcastQueuePositions()
      processDownloadQueue()
    })
    changed()
    return res.success ? { success: true, message: [...notes, `Installed ${t.name} ${rel.tagName ?? ''} (${asset.type || asset.name}).`.replace(/\s+\(/, ' (')].join(' ') } : fail(res.error ?? 'Download failed.')
  }

  // The tracker entry an engine named by id, repository, folder or name stands for.
  async function findTrackedEntry(wanted: string): Promise<{ tracked?: TrackedBackend; candidates: string[] }> {
    const s = await loadSettings()
    const w = wanted.trim().toLowerCase().replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '')
    const hits = s.trackedBackends.filter(t => [t.id, t.repo, t.folderName, t.name].some(v => v.toLowerCase() === w))
    return { tracked: hits.length === 1 ? hits[0] : undefined, candidates: (hits.length ? hits : s.trackedBackends).map(t => `${t.name} (${t.repo})`) }
  }

  // The folder an install is asked to go into: created when missing, and listed among the engines
  // folders (without becoming the main one) so the engines in it are found afterwards.
  async function ensureEngineFolder(raw: string): Promise<{ success: boolean; error?: string; dir?: string; added?: boolean }> {
    const given = raw.trim()
    if (!isAbsolute(given)) return { success: false, error: `"folder" must be an absolute path, not "${given}".` }
    const dir = resolve(given)
    try {
      if (existsSync(dir) && !statSync(dir).isDirectory()) return { success: false, error: `${dir} exists and is not a folder.` }
      mkdirSync(dir, { recursive: true })
    } catch (err) {
      return { success: false, error: `Could not use ${dir}: ${(err as Error).message}` }
    }
    const s = await loadSettings()
    if (dir === BACKEND_DIR || s.externalBackendFolders.includes(dir)) return { success: true, dir, added: false }
    s.externalBackendFolders.push(dir)
    await saveSettings(s)
    BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
    return { success: true, dir, added: true }
  }

  // Folders by path, for the MCP tool (the Settings buttons pick them with a dialog instead).
  type FolderKind = 'models' | 'engines'
  async function folderOpsImpl(kind: FolderKind, action: 'list' | 'add' | 'delete' | 'star', rawPath?: string): Promise<{ success: boolean; error?: string; folders: string[]; main: string; message?: string }> {
    const s = await loadSettings()
    const key = kind === 'models' ? 'externalModelFolders' : 'externalBackendFolders'
    const mainKey = kind === 'models' ? 'mainModelFolder' : 'mainBackendFolder'
    const fallback = kind === 'models' ? MODELS_DIR : BACKEND_DIR
    const state = async (r: { success: boolean; error?: string; message?: string }) => {
      const fresh = await loadSettings()
      const main = kind === 'models' ? await resolveMainModelFolder() : await resolveMainBackendFolder()
      return { ...r, folders: [fallback, ...sortExternalFolders(fresh[key], fresh[mainKey])], main }
    }
    if (action === 'list') return state({ success: true })
    if (!rawPath?.trim()) return state({ success: false, error: `"path" is required to ${action} a folder.` })
    const folder = resolve(rawPath.trim())
    const isDefault = folder === fallback
    if (action === 'add') {
      if (isDefault || s[key].includes(folder)) return state({ success: true, message: 'That folder is already in the list.' })
      if (!existsSync(folder) || !statSync(folder).isDirectory()) return state({ success: false, error: `${folder} is not an existing folder.` })
      // The first folder added becomes the main (starred) one, as in Settings.
      if (s[key].length === 0) s[mainKey] = folder
      s[key].push(folder)
      await saveSettings(s)
    } else if (action === 'delete') {
      if (isDefault) return state({ success: false, error: 'The default folder cannot be removed.' })
      if (!s[key].includes(folder)) return state({ success: false, error: `${folder} is not one of the added folders.` })
      s[key] = s[key].filter((f: string) => f !== folder)
      if (s[mainKey] === folder) s[mainKey] = null
      await saveSettings(s)
    } else {
      if (!isDefault && !s[key].includes(folder)) return state({ success: false, error: `${folder} is not in the list. Add it first.` })
      s[mainKey] = isDefault ? null : folder
      await saveSettings(s)
    }
    if (kind === 'engines') BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
    return state({ success: true, message: action === 'delete' ? 'Removed from the list. Nothing on disk was deleted.' : undefined })
  }

  ipcMain.handle('install-git-engine', async (_e, trackedId: string) => {
    const s = await loadSettings()
    const t = s.trackedBackends.find(x => x.id === trackedId)
    if (!t || t.kind !== 'git') return { success: false, error: 'Not a git-installed engine' }
    if (isCardGit(t)) return runCardEntryInstall(t, true, undefined, true)
    const r = await createGitEngineInstance(t)
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] })
    })
    if (r.success) void refreshStrataVerdicts()
    return r.success ? { success: true, path: r.path } : { success: false, error: r.error }
  })

  ipcMain.handle('update-git-engine', async (_e, trackedId: string, opts?: { pull?: boolean }) => {
    const s = await loadSettings()
    const t = s.trackedBackends.find(x => x.id === trackedId)
    if (!t || t.kind !== 'git') return { success: false, error: 'Not a git-installed engine' }
    if (isCardGit(t)) {
      if (isCardEngineRunning(engineOf(t))) return { success: false, error: 'A model is running on this engine. Stop it first.' }
      const done = await runCardEntryInstall(t, opts?.pull !== false)
      return done.success ? { success: true, updated: true } : done
    }
    const clone = await findGitEngineClone(t)
    if (!clone) return { success: false, error: 'Not installed' }
    if (isEngineRunningFrom(clone)) return { success: false, error: 'A model is running from this install. Stop it first.' }
    const r = await updateGitEngineOnce(clone, t.id)
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] })
    })
    if (!r.error) void refreshStrataVerdicts()
    if (!r.error && r.updated) {
      const failed = await buildStrataNow(clone, t)
      if (failed) return { success: false, error: failed }
    }
    return r.error ? { success: false, error: r.error } : { success: true, updated: r.updated, skipped: r.skipped }
  })

  ipcMain.handle('open-folder', (_e, folderPath: string) => shell.openPath(folderPath))
  ipcMain.handle('clear-logs', () => { clearLogStore() })
  ipcMain.handle('get-paths', async () => ({
    models: MODELS_DIR,
    templates: TEMPLATES_DIR,
    backend: BACKEND_DIR,
    mainModelFolder: await resolveMainModelFolder(),
    mainBackendFolder: await resolveMainBackendFolder(),
    checkpoints: CHECKPOINTS_DIR,
    mainCheckpointFolder: await resolveCheckpointFolder()
  }))
  ipcMain.handle('open-external', (_e, url: string) => {
    if (url.startsWith('https:') || url.startsWith('http:')) shell.openExternal(url)
  })

  // ----- HuggingFace -----
  ipcMain.handle('hf-search', async (_e, query: string, sort = 'downloads', direction = -1) => {
    try {
      const data = await fetchJson(`https://huggingface.co/api/models?search=${encodeURIComponent(query)}&filter=gguf&limit=24&sort=${sort}&direction=${direction}`) as any
      if (!Array.isArray(data)) {
        if (data && data.error) return { error: data.error }
        return { error: 'Unknown response from Hugging Face' }
      }
      return data.map(m => ({ id: m.id, author: m.author || m.id.split('/')[0] || '', name: m.id.split('/').pop() || m.id, downloads: m.downloads || 0, likes: m.likes || 0, tags: m.tags || [], lastModified: m.createdAt || m.lastModified || '' }))
    } catch (err) { return { error: String(err) } }
  })
  // Quants usually sit in one folder each, so the whole tree is listed. A long
  // listing comes in pages; each response names the next one in a Link header.
  ipcMain.handle('hf-get-files', async (_e, repoId: string) => {
    try {
      const entries: any[] = []
      let next: string | null = `https://huggingface.co/api/models/${repoId}/tree/main?recursive=true`
      for (let page = 0; next && page < 50; page++) {
        const res: JsonResponse = await fetchJsonResponse(next)
        entries.push(...(res.body as any[]))
        const m = String(res.headers.link || '').match(/<([^>]+)>\s*;\s*rel="next"/)
        next = m && new URL(m[1]).hostname === 'huggingface.co' ? m[1] : null
      }
      return entries.filter((f: any) => f.type === 'file' && /\.(gguf|strata|basalt|rad)$/i.test(f.path)).map((f: any) => ({
        name: f.path,
        size: f.size || 0,
        downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${f.path}`
      }))
    } catch (err) { return { error: String(err) } }
  })
  ipcMain.handle('hf-open-models-dir', async () => shell.openPath(await resolveMainModelFolder()))

  ipcMain.handle('onDownloadProgress', () => {})
  ipcMain.handle('removeDownloadListener', () => {})
  ipcMain.handle('get-version', () => app.getVersion())

  // ----- GitHub access token (raises the API rate limit for update checks) -----
  ipcMain.handle('github-token-status', () => githubTokenStatus())
  // Validated against /rate_limit before being stored, so a typo never
  // replaces a working token.
  ipcMain.handle('github-token-set', async (_e, raw: string) => {
    const token = String(raw || '').trim()
    if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) return { success: false, error: 'That does not look like a GitHub token.' }
    try {
      const body = await new Promise<any>((resolvePromise, reject) => {
        const req = https.get('https://api.github.com/rate_limit', {
          headers: { 'User-Agent': `xlm-studio/${app.getVersion()}`, Accept: 'application/json', Authorization: `Bearer ${token}` }
        }, (res) => {
          let data = ''
          res.on('data', (c) => (data += c))
          res.on('end', () => {
            if (res.statusCode === 401) return reject(new Error('GitHub rejected this token (HTTP 401).'))
            if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`))
            try { resolvePromise(JSON.parse(data)) } catch (e) { reject(e) }
          })
        })
        req.on('error', reject)
        req.setTimeout(15000, () => req.destroy(new Error('Request timed out')))
      })
      const { encrypted } = saveGithubToken(token)
      return { success: true, encrypted, limit: body?.resources?.core?.limit as number | undefined }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('github-token-clear', () => { clearGithubToken(); return { success: true } })

  // ----- Theme -----
  ipcMain.handle('get-theme', async () => {
    const s = await loadSettings()
    return s.theme
  })
  ipcMain.handle('set-theme', async (_e, theme: ThemePref) => {
    const s = await loadSettings()
    s.theme = (['system', 'dark', 'light'].includes(theme) ? theme : 'system') as ThemePref
    await saveSettings(s)
    applyNativeTheme(s.theme)
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('theme-changed', s.theme)
    })
    return { success: true, theme: s.theme }
  })
  ipcMain.handle('get-system-theme', () => {
    try {
      // nativeTheme.shouldUseDarkColors is the most reliable signal.
      return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    } catch {
      return 'dark' // fallback per spec
    }
  })

  // ----- CPU info (for thread slider bounds + recommended defaults) -----
  async function getCpuInfoImpl() {
    const os = await import('os')
    const cpus = os.cpus()
    let physicalCores = cpus.length
    let modelName = cpus[0]?.model || 'Unknown CPU'
    try {
      const si = (await import('systeminformation')).default
      const cpu = await si.cpu()
      if (cpu.physicalCores && cpu.physicalCores > 0) physicalCores = cpu.physicalCores
      else if (cpu.cores && cpu.cores > 0) physicalCores = cpu.cores
      if (cpu.brand) modelName = `${cpu.manufacturer || ''} ${cpu.brand}`.trim()
    } catch {
      // systeminformation unavailable — fall back to logical count.
    }
    return {
      physicalCores,
      logicalCores: cpus.length,
      modelName
    }
  }
  ipcMain.handle('get-cpu-info', async () => getCpuInfoImpl())

  // ----- GGUF speculation auto-detection -----
  // Returns the HIGHEST-tier speculative decoding method detected for a
  // model, considering both:
  //  (a) internal metadata (Tier 1, Native MTP) — a static fact of the
  //      model's own GGUF metadata (see detectHasNativeMtp / get-gguf-metadata's
  //      hasNativeMtp field). Passed in by the caller, from the same cached,
  //      disk-persisted metadata the rest of the UI reads — extracted once
  //      per model, never re-scanned here.
  //  (b) sidecar files (Tiers 2-5 — separate .gguf files in the same folder
  //      as the base model, classified by filename keyword per the tier
  //      table), the same general pattern as mmproj sidecar detection. This
  //      part IS re-scanned every call — sidecars are just files, the user
  //      can add or remove them at any time, so this should always reflect
  //      the current folder contents rather than a cached-forever answer.
  // Also returns every other candidate found (not just the winner), so the
  // UI can offer manual selection among them — e.g. switching to a lower-
  // tier Draft Model even when a higher-tier method was auto-selected, or
  // choosing between multiple same-tier sidecar files.
  async function detectSpeculationImpl(modelPath: string, hasNativeMtp?: boolean) {
    try {
      if (!modelPath || !existsSync(modelPath)) return { tier: 0, method: 'off' as const, candidates: [] }

      const internalMtpFound = !!hasNativeMtp
      const internalReason = 'MTP (Multi-Token Prediction / nextn) declared in model metadata'

      // Sidecar scan — every OTHER .gguf-family file in the same folder,
      // classified by filename. Collect every match (not just the best) so
      // the UI can offer manual selection among all of them.
      const folder = dirname(modelPath)
      const baseName = basename(modelPath)
      const sidecarCandidates: { tier: number; method: SpecMethod; label: string; path: string; name: string }[] = []
      try {
        const entries = await fsPromises.readdir(folder, { withFileTypes: true })
        for (const e of entries) {
          if (!e.isFile() || e.name === baseName) continue
          const cls = classifySidecarFilename(e.name)
          if (!cls) continue
          try {
            const st = await fsPromises.stat(join(folder, e.name))
            if (!isSpecDecodeSidecarFile(e.name, st.size)) continue
            sidecarCandidates.push({ tier: cls.tier, method: cls.method, label: cls.label, path: join(folder, e.name), name: e.name })
          } catch {}
        }
      } catch {}
      sidecarCandidates.sort((a, b) => b.tier - a.tier)

      const candidates: { tier: number; method: SpecMethod; label: string; path: string | null; name: string | null; reason: string }[] = []
      if (internalMtpFound) {
        candidates.push({ tier: 1, method: 'native-mtp', label: 'Native MTP', path: null, name: null, reason: internalReason })
      }
      for (const c of sidecarCandidates) {
        candidates.push({ tier: c.tier, method: c.method, label: c.label, path: c.path, name: c.name, reason: `${c.label} sidecar detected: ${c.name}` })
      }

      if (candidates.length === 0) return { tier: 0, method: 'off' as const, candidates: [] }
      // Winner = highest tier (ties broken by whichever was found first —
      // internal MTP, if tied with a sidecar somehow, since tiers are
      // distinct integers this practically never ties in normal use).
      const winner = [...candidates].sort((a, b) => b.tier - a.tier)[0]
      return { tier: winner.tier, method: winner.method, path: winner.path, reason: winner.reason, candidates }
    } catch (err) {
      return { tier: 0, method: 'off' as const, candidates: [], error: String(err) }
    }
  }
  ipcMain.handle('detect-speculation', async (_e, modelPath: string, hasNativeMtp?: boolean) => detectSpeculationImpl(modelPath, hasNativeMtp))

  // ----- GGUF metadata parser (features 12/13/14/16/29) -----
  // Parses the GGUF binary header to extract block_count, context_length,
  // expert_count, chat_template, hidden_size, kv_heads, AND the full attention
  // geometry needed for BPW-accurate KV-cache VRAM math (head_count,
  // key_length, value_length, sliding_window, MLA kv_lora_rank/qk_rope_head_dim,
  // file_type). Uses a typed reader that walks the metadata KV array and tensor
  // info array.
  // A split model's shards land one by one while it downloads and its weights
  // are the sum of all of them, so a size cached while some were missing would
  // stay too small after the rest arrive (and every memory estimate with it).
  // The keys are in the first shard, so only the size and the count are redone.
  // The per-layer token embedding table of a GGUF in MB (0 when it has none), from the tensor tables of all its
  // shards; undefined while a shard is missing or the file cannot be read.
  async function perLayerEmbdMBOf(modelPath: string): Promise<number | undefined> {
    try {
      if (isStrataPackFile(modelPath) || isBasaltFile(modelPath) || isRadFile(modelPath)) return undefined
      const fp = await fingerprintCached(modelPath)
      return fp ? Math.round((fp.pleBytes ?? 0) / (1024 * 1024)) : undefined
    } catch {
      return undefined
    }
  }

  // Metadata cached before the table size was recorded, or while a shard was missing, gets it now.
  async function withPerLayerEmbd(modelPath: string, meta: any) {
    if (meta.perLayerEmbdMB !== undefined || !existsSync(modelPath)) return meta
    const mb = await perLayerEmbdMBOf(modelPath)
    if (mb === undefined) return meta
    const next = { ...meta, perLayerEmbdMB: mb }
    metadataCache[modelPath] = next
    saveMetadataCache()
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('gguf-metadata-updated', { modelPath, meta: next })
    })
    return next
  }

  async function refreshShardedSize(modelPath: string, meta: any) {
    if (!parseShardName(basename(modelPath)) || !existsSync(modelPath)) return meta
    const set = await ggufSetSize(modelPath)
    const mb = Math.round(set.bytes / (1024 * 1024))
    if (meta.fileSizeMB === mb && meta.shardsPresent === set.present && meta.shardsTotal === set.total) return meta
    const next = { ...meta, fileSizeMB: mb, shardsPresent: set.present, shardsTotal: set.total }
    metadataCache[modelPath] = next
    saveMetadataCache()
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('gguf-metadata-updated', { modelPath, meta: next })
    })
    return next
  }

  // A .strata pack has no GGUF header: its facts are in the manifest (Section 0).
  // A pack whose manifest cannot be unpacked still gets a family from its name
  // or size, and the engine reads the file itself when it starts.
  async function extractStrataPackMetadata(modelPath: string, result: any) {
    const fn = basename(modelPath)
    const tell = (status: 'done' | 'error') => BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('metadata-extracting', { modelPath, name: fn, status })
    })
    const pack = await readStrataPack(modelPath)
    // Not cached: a download in progress becomes readable later.
    if (!pack.header) { tell('error'); return { ...result, error: `Not a usable .strata file: ${pack.problem ?? 'unreadable'}` } }
    const facts = pack.manifest ? strataPackMetadata(pack.manifest) : null
    const manifestFamily = pack.manifest ? strataPackFamily(pack.manifest) : null
    Object.assign(result, {
      fileSizeMB: Math.round(pack.size / (1024 * 1024)),
      architecture: facts?.architecture ?? null, modelName: facts?.modelName ?? null, chatTemplate: facts?.chatTemplate ?? null,
      blockCount: facts?.blockCount ?? null, contextLength: facts?.contextLength ?? null, expertCount: facts?.expertCount ?? null,
      hiddenSize: facts?.hiddenSize ?? null, kvHeads: facts?.kvHeads ?? null, headCount: facts?.headCount ?? null,
      isMoe: (facts?.expertCount ?? 0) > 0,
      fileType: 'Strata pack',
      strataPack: { family: manifestFamily ?? strataPackFamilyFromHints(fn, pack.size), manifestRead: !!pack.manifest, layout: pack.header.layout },
      // Section 1 and Section 4 sizes: what the memory estimate starts from.
      strataWeights: strataPackWeights(pack.header)
    })
    result.schemaVersion = METADATA_SCHEMA_VERSION
    metadataCache[modelPath] = result
    saveMetadataCache()
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('gguf-metadata-updated', { modelPath, meta: result })
        win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'done' })
      }
    })
    return result
  }

  // A .basalt pack carries the source GGUF's keys in its meta section, so the facts are read
  // from there. Its size is the parts together; the engine checks the rest when it starts.
  async function extractBasaltMetadata(modelPath: string, result: any) {
    const fn = basename(modelPath)
    const tell = (status: 'done' | 'error') => BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('metadata-extracting', { modelPath, name: fn, status })
    })
    const pack = await readBasaltPack(modelPath)
    // Not cached: a download in progress becomes readable later.
    if (!pack.header || !pack.meta) { tell('error'); return { ...result, error: `Not a usable .basalt file: ${pack.problem ?? 'unreadable'}` } }
    const facts = basaltFacts(pack.meta, pack.header.sections.map(x => x.name))
    let bytes = pack.size
    let present = 1
    const total = pack.header.extraParts + 1
    if (total > 1) {
      const part = parseBasaltPartName(fn)
      present = 0
      bytes = 0
      for (let i = 1; i <= total; i++) {
        const p = part ? join(dirname(modelPath), `${part.prefix}-${String(i).padStart(2, '0')}${part.ext}`) : modelPath
        try { bytes += (await fsPromises.stat(p)).size; present++ } catch {}
      }
      result.shardsPresent = present
      result.shardsTotal = total
    }
    Object.assign(result, {
      fileSizeMB: Math.round(bytes / (1024 * 1024)),
      architecture: facts.architecture, modelName: facts.modelName, chatTemplate: facts.chatTemplate,
      blockCount: facts.blockCount, contextLength: facts.contextLength, expertCount: facts.expertCount,
      expertUsedCount: facts.expertUsedCount, hiddenSize: facts.hiddenSize, headCount: facts.headCount,
      headCountKv: facts.kvHeads, kvHeads: facts.kvHeads, vocabSize: facts.vocabSize,
      isMoe: (facts.expertCount ?? 0) > 0, hasNativeMtp: facts.hasNativeMtp, hasVision: facts.hasVision,
      fileType: 'Basalt pack'
    })
    result.schemaVersion = METADATA_SCHEMA_VERSION
    metadataCache[modelPath] = result
    saveMetadataCache()
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('gguf-metadata-updated', { modelPath, meta: result })
        win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'done' })
      }
    })
    return result
  }

  async function extractRadMetadata(modelPath: string, result: any) {
    const facts = await readRadFacts(modelPath)
    const n = (key: string) => (typeof facts.values[key] === 'number' && (facts.values[key] as number) > 0 ? facts.values[key] as number : null)
    Object.assign(result, {
      architecture: facts.architecture, modelName: facts.modelName,
      blockCount: n('n_layers'), contextLength: n('n_ctx_train'), expertCount: n('n_expert'), expertUsedCount: n('n_expert_used'),
      hiddenSize: n('n_embd'), headCount: n('n_head'), headCountKv: n('n_head_kv'), kvHeads: n('n_head_kv'), vocabSize: n('n_vocab'),
      isMoe: (n('n_expert') ?? 0) > 0, fileType: facts.quant ? `rad ${facts.quant.slice(0, 40)}` : 'rad',
      schemaVersion: METADATA_SCHEMA_VERSION
    })
    metadataCache[modelPath] = result
    saveMetadataCache()
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('gguf-metadata-updated', { modelPath, meta: result })
    })
    return result
  }

  async function extractGgufMetadataImpl(modelPath: string) {
    // Check the persistent cache first — metadata is stable for a given
    // file (it's read from the GGUF header), so caching avoids re-parsing on
    // every view. The cache is pruned in `list-models` when files disappear.
    // Only trust a cached entry if it was written by the CURRENT
    // metadata schema. Older entries (missing e.g. fullAttentionInterval,
    // or any other field added since) fall through and get re-extracted —
    // otherwise a stale cache silently masks any fix to the extraction logic.
    // A pack cached before packs carried their weights is read again.
    // A .basalt pack cached while a part was still downloading is read again once all are there.
    const stalePack = (m: any) => (isStrataPackFile(modelPath) && m.strataWeights === undefined) || (isBasaltFile(modelPath) && (m.hasVision === undefined || (!!m.shardsTotal && m.shardsPresent !== m.shardsTotal)))
    if (modelPath && !metadataCache[modelPath]) {
      const restored = await restoreMetadata(await modelFolders(), modelPath, METADATA_SCHEMA_VERSION)
      if (restored && !stalePack(restored)) {
        metadataCache[modelPath] = restored
        saveMetadataCache()
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('gguf-metadata-updated', { modelPath, meta: restored })
        })
      }
    }
    if (modelPath && metadataCache[modelPath] && metadataCache[modelPath].schemaVersion === METADATA_SCHEMA_VERSION && !stalePack(metadataCache[modelPath])) {
      return await withPerLayerEmbd(modelPath, await refreshShardedSize(modelPath, metadataCache[modelPath]))
    }
    // Broadcast that extraction is starting (for the renderer notification).
    if (modelPath) {
      const fn = basename(modelPath)
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'extracting' })
      })
    }
    const result: any = {
      blockCount: null, contextLength: null, expertCount: null,
      chatTemplate: null, hiddenSize: null, kvHeads: null,
      modelName: null, architecture: null, isMoe: false, fileSizeMB: 0,
      // BPW-accurate VRAM math: full attention geometry + file type.
      headCount: null, headCountKv: null, keyLength: null, valueLength: null,
      slidingWindow: null, kvLoraRank: null, qkRopeHeadDim: null,
      expertUsedCount: null, expertSharedCount: null,
      fileType: null, fileTypeValue: null, fileTypeInternal: null, fileTypeFilenameHint: null, vocabSize: null, fullAttentionInterval: null,
      // Speculative decoding Tier 1 — see detectHasNativeMtp above. Extracted
      // once here (same pass as everything else) and cached with the rest of
      // this metadata, instead of a separate re-scan every time the
      // Speculative Decoding widget wants to know.
      hasNativeMtp: false
    }
    try {
      if (!modelPath || !existsSync(modelPath)) {
        // Every other exit path (success further below, and the catch
        // block) sends a matching 'done'/'error' broadcast to clear the
        // renderer's "extracting…" indicator for this path. This early
        // return was the one exception — for a Template whose model file
        // had been deleted, the indicator (and, worse, retry_the effects
        // that key off "no cached metadata yet") never learned extraction
        // had finished, so it looked like it was extracting forever, and
        // never actually cached the "not found" result either (see below).
        if (modelPath) {
          const fn = basename(modelPath)
          BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'error' })
          })
        }
        return { ...result, error: 'File not found' }
      }
      if (isStrataPackFile(modelPath)) return await extractStrataPackMetadata(modelPath, result)
      if (isBasaltFile(modelPath)) return await extractBasaltMetadata(modelPath, result)
      if (isRadFile(modelPath)) return await extractRadMetadata(modelPath, result)
      // The weights of a split model are spread over all its shards.
      const set = await ggufSetSize(modelPath)
      result.fileSizeMB = Math.round(set.bytes / (1024 * 1024))
      if (set.total > 1) { result.shardsPresent = set.present; result.shardsTotal = set.total }
      result.perLayerEmbdMB = await perLayerEmbdMBOf(modelPath)
      // The keys of a split model are in its first shard; a template may name another.
      const readPath = ggufFirstShard(modelPath)

      // ====== PRIORITY 1: Use native llama-gguf tool if available ======
      // This uses the C gguf_init_from_file() implementation, guaranteeing
      // 100% correct parsing for ANY GGUF file, regardless of version or
      // converter quirks (Unsloth, official, etc.)
      const ggufTool = await findGgufTool()
      if (ggufTool) {
        console.log('[GGUF] Using native llama-gguf tool:', ggufTool)
        const toolOutput = await runGgufTool(ggufTool, readPath)
        if (toolOutput && toolOutput.length > 50) {
          console.log('[GGUF] llama-gguf output length:', toolOutput.length)
          const kv = parseGgufToolOutput(toolOutput)
          console.log('[GGUF] llama-gguf parsed keys:', Object.keys(kv).join(', '))
          // Extract values from the native tool output.
          // The tool prints keys like "llama.block_count", "llama.context_length", etc.
          const arch = (kv['general.architecture'] || kv['architecture'] || '').toLowerCase()
          result.architecture = arch || null
          result.modelName = kv['general.name'] || kv['name'] || null
          result.chatTemplate = kv['tokenizer.chat_template'] || kv['chat_template'] || null
          // Resolve architecture-specific keys.
          const resolve = (suffix: string): number | null => {
            const patterns = [`${arch}.${suffix}`, suffix]
            for (const p of patterns) {
              if (kv[p] !== undefined) {
                const n = parseInt(kv[p], 10)
                if (!isNaN(n)) return n
              }
            }
            for (const k of Object.keys(kv)) {
              if (k.endsWith(`.${suffix}`)) {
                const n = parseInt(kv[k], 10)
                if (!isNaN(n)) return n
              }
            }
            return null
          }
          result.blockCount = resolve('block_count')
          result.contextLength = resolve('context_length')
          result.expertCount = resolve('expert_count')
          result.hiddenSize = resolve('embedding_length')
          result.kvHeads = resolve('attention.head_count_kv')
          // BPW math: full attention geometry.
          result.headCount = resolve('attention.head_count')
          result.headCountKv = result.kvHeads
          result.keyLength = resolve('attention.key_length')
          result.valueLength = resolve('attention.value_length')
          result.slidingWindow = resolve('attention.sliding_window')
          result.kvLoraRank = resolve('attention.kv_lora_rank')
          result.qkRopeHeadDim = resolve('attention.qk_rope_head_dim')
          result.expertUsedCount = resolve('expert_used_count')
          result.expertSharedCount = resolve('expert_shared_count')
          // Hybrid SSM/attention — only every Nth layer carries KV.
          result.fullAttentionInterval = resolve('full_attention_interval') || resolve('attention.full_attention_interval')
          // file_type: numeric enum → human-readable name for the BPW table.
          const ftVal = resolve('file_type')
          result.fileTypeValue = ftVal
          result.fileTypeInternal = ftVal !== null ? ggufFileTypeName(ftVal) : null
          result.fileTypeFilenameHint = parseQuantFromFilename(modelPath)
          // FileType now PRIMARILY reflects the
          // internal metadata (matches what llama-server itself reports when
          // loading the model) — see parseQuantFromFilename comment above.
          // The filename-derived label is only used as a fallback when the
          // internal field is missing entirely.
          result.fileType = result.fileTypeInternal || result.fileTypeFilenameHint
          // vocab size: count of tokenizer.ggml.tokens array (if present).
          const vocabArrLen = (() => {
            // The native tool may print "tokenizer.ggml.tokens" as a count or array.
            const v = kv['tokenizer.ggml.tokens']
            if (v !== undefined) {
              const n = parseInt(v, 10)
              if (!isNaN(n) && n > 0) return n
            }
            return null
          })()
          result.vocabSize = vocabArrLen
          result.isMoe = (result.expertCount || 0) > 0
          result.hasNativeMtp = detectHasNativeMtp(kv)
          // If we got the essential fields, return immediately — no need for JS fallback.
          if (result.blockCount && result.contextLength) {
            console.log('[GGUF] Native tool succeeded: blockCount=' + result.blockCount + ' contextLength=' + result.contextLength + ' chatTemplate=' + (result.chatTemplate ? 'yes' : 'no'))
            // Stamp + persist to metadataCache/disk here, same as the JS
            // fallback path does below — without this, every call for a
            // model whose metadata only the native tool can resolve would
            // have to re-run the tool from scratch, defeating the point of
            // the persisted cache.
            result.schemaVersion = METADATA_SCHEMA_VERSION
            if (modelPath) {
              metadataCache[modelPath] = result
              saveMetadataCache()
              const fn = basename(modelPath)
              BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) {
                  win.webContents.send('gguf-metadata-updated', { modelPath, meta: result })
                  win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'done' })
                }
              })
            }
            return result
          }
          // If chatTemplate is missing but everything else is found, try the JS fallback for just that.
          if (!result.chatTemplate) {
            console.log('[GGUF] Native tool missing chat_template — trying JS fallback for that field')
          }
        } else {
          console.log('[GGUF] llama-gguf produced no output — falling back to JS parser')
        }
      } else {
        console.log('[GGUF] No llama-gguf tool found — using JS parser only')
      }

      // ====== FALLBACK: JS parser (if native tool not available or failed) ======
      const fd = await fsPromises.open(readPath, 'r')
      // Read header: magic(4) + version(4) + tensor_count(8) + metadata_kv_count(8)
      const header = Buffer.alloc(24)
      await fd.read(header, 0, 24, 0)
      const magic = header.toString('ascii', 0, 4)
      if (magic !== 'GGUF') { await fd.close(); return { ...result, error: 'Not a valid GGUF file' } }
      const version = header.readUInt32LE(4)
      let offset = 8
      let tensorCount: number
      let kvCount: number
      if (version >= 3) {
        // GGUF v3+: tensor_count (u64) and metadata_kv_count (u64)
        tensorCount = Number(readU64(header, offset)); offset += 8
        kvCount = Number(readU64(header, offset)); offset += 8
      } else {
        // GGUF v1/v2: tensor_count (u32) and metadata_kv_count (u32)
        tensorCount = header.readUInt32LE(offset); offset += 4
        kvCount = header.readUInt32LE(offset); offset += 4
      }
      console.log('[GGUF] version:', version, '| tensorCount:', tensorCount, '| kvCount:', kvCount)

      // We'll read metadata KV pairs sequentially from the file. Each KV is:
      // key(gguf_string) + value_type(u32) + value(varies by type)
      // gguf_string = u64 length + bytes (no null terminator) [v3+] or u32 [v1/v2]
      const chunkSize = 512 * 1024 // 512 KB read window
      // v3: header = 4(magic) + 4(version) + 8(tensor_count) + 8(kv_count) = 24
      // v1/v2: header = 4(magic) + 4(version) + 4(tensor_count) + 4(kv_count) = 16
      let fileOffset = version >= 3 ? 24 : 16
      const readBuf = Buffer.alloc(chunkSize)
      async function readBytes(n: number): Promise<Buffer> {
        const out = Buffer.alloc(n)
        let read = 0
        while (read < n) {
          const start = Math.floor(fileOffset / chunkSize) * chunkSize
          const offInChunk = fileOffset % chunkSize
          const avail = Math.min(chunkSize - offInChunk, n - read)
          await fd.read(readBuf, 0, chunkSize, start)
          readBuf.copy(out, read, offInChunk, offInChunk + avail)
          fileOffset += avail
          read += avail
        }
        return out
      }
      async function readString(): Promise<string> {
        // GGUF v3+: string length is u64. v1/v2: u32.
        const lenBytes = version >= 3 ? 8 : 4
        const lenBuf = await readBytes(lenBytes)
        const len = version >= 3 ? Number(readU64(lenBuf, 0)) : lenBuf.readUInt32LE(0)
        if (len > 10 * 1024 * 1024) return '' // sanity cap at 10 MB
        const strBuf = await readBytes(len)
        return strBuf.toString('utf-8')
      }
      async function readValue(type: number): Promise<any> {
        // GGUF metadata value types (from the official spec):
        // https://github.com/ggerganov/ggml/blob/master/docs/gguf.md
        switch (type) {
          case 0: { const b = await readBytes(1); return b.readUInt8(0) }         // UINT8
          case 1: { const b = await readBytes(1); return b.readInt8(0) }          // INT8
          case 2: { const b = await readBytes(2); return b.readUInt16LE(0) }      // UINT16
          case 3: { const b = await readBytes(2); return b.readInt16LE(0) }       // INT16
          case 4: { const b = await readBytes(4); return b.readUInt32LE(0) }      // UINT32
          case 5: { const b = await readBytes(4); return b.readInt32LE(0) }       // INT32
          case 6: { const b = await readBytes(4); return b.readFloatLE(0) }       // FLOAT32
          case 7: { const b = await readBytes(1); return b[0] !== 0 }             // BOOL
          case 8: { return await readString() }                                    // STRING
          case 9: { // ARRAY
            const tBuf = await readBytes(4)
            const arrType = tBuf.readUInt32LE(0)
            // GGUF v3+: array length is u64. v1/v2: u32.
            const arrLenBytes = version >= 3 ? 8 : 4
            const lBuf = await readBytes(arrLenBytes)
            const arrLen = version >= 3 ? Number(readU64(lBuf, 0)) : lBuf.readUInt32LE(0)
            const arr: any[] = []
            for (let i = 0; i < arrLen && i < 100000; i++) arr.push(await readValue(arrType))
            return arr
          }
          case 10: { const b = await readBytes(8); return Number(b.readBigUInt64LE(0)) } // UINT64
          case 11: { const b = await readBytes(8); return Number(b.readBigInt64LE(0)) }  // INT64
          case 12: { const b = await readBytes(8); return b.readDoubleLE(0) }            // FLOAT64
          default: return null
        }
      }

      // Walk metadata KV pairs — with per-KV error recovery so a single bad
      // value doesn't kill the entire parse.
      let architecture = ''
      const allMeta: Record<string, any> = {}  // store all keys for robust resolution
      for (let i = 0; i < kvCount && i < 500; i++) {
        try {
          const key = await readString()
          const typeBuf = await readBytes(4)
          const valueType = typeBuf.readUInt32LE(0)
          // Skip arrays entirely (they can be huge and we don't need them).
          // Read just enough to advance the file offset.
          if (valueType === 9) {
            // ARRAY: read array type + length, then skip all elements
            const arrTypeBuf = await readBytes(4)
            const arrType = arrTypeBuf.readUInt32LE(0)
            const arrLenBytes = version >= 3 ? 8 : 4
            const lBuf = await readBytes(arrLenBytes)
            const arrLen = version >= 3 ? Number(readU64(lBuf, 0)) : lBuf.readUInt32LE(0)
            // Skip array elements by reading and discarding
            for (let j = 0; j < Math.min(arrLen, 1000000); j++) {
              await readValue(arrType)
            }
            allMeta[key.toLowerCase()] = []
            continue
          }
          const value = await readValue(valueType)
          const lk = key.toLowerCase()
          allMeta[lk] = value
          if (lk === 'general.architecture' && !result.architecture) { architecture = String(value); result.architecture = architecture }
          if (lk === 'general.name' && !result.modelName) result.modelName = String(value)
          if (lk === 'tokenizer.chat_template' && !result.chatTemplate) result.chatTemplate = String(value)
        } catch (kvErr) {
          // If we hit an error on this KV pair, log it and stop parsing further
          // (we can't reliably continue since fileOffset may be wrong).
          console.log('[GGUF] Parse error at KV pair', i, ':', String(kvErr))
          break
        }
      }
      // Resolve architecture-specific keys AFTER the full walk (architecture
      // might be set late in the metadata). Check arch-prefixed, then any key
      // ending with the suffix.
      const arch = architecture.toLowerCase()
      const resolve = (suffix: string): number | null => {
        // 1. Exact arch-prefixed match (e.g. "llama.block_count")
        if (arch && allMeta[`${arch}.${suffix}`] !== undefined) return Number(allMeta[`${arch}.${suffix}`])
        // 2. Unprefixed match (e.g. "block_count")
        if (allMeta[suffix] !== undefined) return Number(allMeta[suffix])
        // 3. Any key ending with the suffix (e.g. "llama.block_count" when arch is unknown)
        for (const k of Object.keys(allMeta)) {
          if (k.endsWith(`.${suffix}`) && allMeta[k] !== undefined) return Number(allMeta[k])
        }
        return null
      }
      // For MoE models, block_count might be stored as "llama.block_count"
      // but some converters store it differently. Try multiple variants.
      // Only set if the native tool didn't already find it.
      if (!result.blockCount) result.blockCount = resolve('block_count')
      if (!result.blockCount) result.blockCount = resolve('n_layers') || resolve('n_blocks')
      if (!result.contextLength) result.contextLength = resolve('context_length')
      if (!result.contextLength) result.contextLength = resolve('n_ctx') || resolve('max_context_length')
      if (!result.expertCount) result.expertCount = resolve('expert_count')
      if (!result.expertCount) result.expertCount = resolve('n_experts')
      // expert_used_count: the number of active experts used for generation.
      if (!(result as any).expertUsedCount) {
        (result as any).expertUsedCount = resolve('expert_used_count') || resolve('n_experts_used')
      }
      if (!result.hiddenSize) result.hiddenSize = resolve('embedding_length')
      if (!result.hiddenSize) result.hiddenSize = resolve('n_embd')
      if (!result.kvHeads) {
        const kvHeadsVal = (() => {
          if (arch && allMeta[`${arch}.attention.head_count_kv`] !== undefined) return Number(allMeta[`${arch}.attention.head_count_kv`])
          if (allMeta['attention.head_count_kv'] !== undefined) return Number(allMeta['attention.head_count_kv'])
          for (const k of Object.keys(allMeta)) {
            if (k.endsWith('.attention.head_count_kv')) return Number(allMeta[k])
          }
          return null
        })()
        result.kvHeads = kvHeadsVal
      }
      // BPW math: full attention geometry from the JS fallback too.
      if (!result.headCount) result.headCount = resolve('attention.head_count')
      if (!result.headCountKv) result.headCountKv = result.kvHeads
      if (!result.keyLength) result.keyLength = resolve('attention.key_length')
      if (!result.valueLength) result.valueLength = resolve('attention.value_length')
      if (!result.slidingWindow) result.slidingWindow = resolve('attention.sliding_window')
      if (!result.kvLoraRank) result.kvLoraRank = resolve('attention.kv_lora_rank')
      if (!result.qkRopeHeadDim) result.qkRopeHeadDim = resolve('attention.qk_rope_head_dim')
      if (!result.expertSharedCount) result.expertSharedCount = resolve('expert_shared_count')
      // Hybrid SSM/attention — JS fallback extraction too.
      if (!(result as any).fullAttentionInterval) {
        (result as any).fullAttentionInterval = resolve('full_attention_interval') || resolve('attention.full_attention_interval')
      }
      if (!result.fileTypeValue) {
        const ftv = resolve('file_type')
        result.fileTypeValue = ftv
        if (ftv !== null) (result as any).fileTypeInternal = ggufFileTypeName(ftv)
      }
      // Prefer internal metadata (matches
      // llama-server's own reporting) — see native-tool path above.
      if (!(result as any).fileTypeFilenameHint) {
        (result as any).fileTypeFilenameHint = parseQuantFromFilename(modelPath)
      }
      if (!result.fileType) {
        result.fileType = (result as any).fileTypeInternal || (result as any).fileTypeFilenameHint || null
      }
      // vocab size: count of tokenizer.ggml.tokens array (the JS parser stores
      // arrays as [] so we can't get the length here; best-effort via vocab_size key).
      if (!result.vocabSize) result.vocabSize = resolve('tokenizer.ggml.tokens.count') || resolve('vocab_size')
      if (!result.hasNativeMtp) result.hasNativeMtp = detectHasNativeMtp(allMeta)

      // Fallback byte-scan — if the structured parse failed to find
      // block_count, context_length, or chat_template, do a raw byte search
      // in the first 8 MB of the file. This catches cases where the structured
      // parse broke partway through due to a large array or parse error.
      if (!result.blockCount || !result.contextLength || !result.chatTemplate) {
        try {
          // Re-open from the beginning and read the first 8 MB
          const scanFd = await fsPromises.open(readPath, 'r')
          const scanBuf = Buffer.alloc(16 * 1024 * 1024) // 16 MB scan window (increased for large tokenizers)
          const { bytesRead } = await scanFd.read(scanBuf, 0, scanBuf.length, 0)
          await scanFd.close()
          const scanStr = scanBuf.subarray(0, bytesRead).toString('latin1')
          const lowerScan = scanStr.toLowerCase()
          // Cheap safety net: if the structured KV walk broke early (or the
          // model has enough metadata that nextn_predict_layers falls outside
          // this parser's 500-KV cap) and hasNativeMtp is still unset, a raw
          // substring check over this same already-read 16 MB prefix is
          // free — no extra I/O, no full tensor-list walk like the old
          // dedicated scan used to require.
          if (!result.hasNativeMtp && (lowerScan.includes('nextn_predict_layers') || lowerScan.includes('multi_token_prediction'))) {
            result.hasNativeMtp = true
          }

          // Helper: find a metadata key in the byte stream and read the value
          // that follows it. In GGUF, after a string key comes a u32 value type,
          // then the value. We search for the key bytes, then parse forward.
          function findUint32AfterKey(keyName: string): number | null {
            // The key is stored as: u64 length + UTF-8 bytes + u32 type + value
            const keyBytes = Buffer.from(keyName, 'utf-8')
            const keyIdx = scanBuf.indexOf(keyBytes, 0, 'latin1')
            if (keyIdx === -1) return null
            // After the key bytes, there should be a u32 value type at offset keyIdx + keyBytes.length
            // But the key is preceded by a u64 length. We need to find the START of the length.
            // Actually, since we found the key bytes, the u32 type is right after:
            const afterKey = keyIdx + keyBytes.length
            if (afterKey + 4 > bytesRead) return null
            const valueType = scanBuf.readUInt32LE(afterKey)
            // For UINT32 (type 4), the value is the next 4 bytes.
            if (valueType === 4 || valueType === 5) {
              const valOffset = afterKey + 4
              if (valOffset + 4 > bytesRead) return null
              return scanBuf.readUInt32LE(valOffset)
            }
            return null
          }

          function findStringAfterKey(keyName: string): string | null {
            const keyBytes = Buffer.from(keyName, 'utf-8')
            const keyIdx = scanBuf.indexOf(keyBytes, 0, 'latin1')
            if (keyIdx === -1) return null
            const afterKey = keyIdx + keyBytes.length
            if (afterKey + 4 > bytesRead) return null
            const valueType = scanBuf.readUInt32LE(afterKey)
            // For STRING (type 8), the value is u64 length + UTF-8 bytes.
            if (valueType === 8) {
              const lenOffset = afterKey + 4
              if (lenOffset + 8 > bytesRead) return null
              const strLen = Number(scanBuf.readBigUInt64LE(lenOffset))
              if (strLen <= 0 || strLen > 1024 * 1024) return null
              const strStart = lenOffset + 8
              if (strStart + strLen > bytesRead) return null
              return scanBuf.subarray(strStart, strStart + strLen).toString('utf-8')
            }
            return null
          }

          // Try various key patterns for block_count
          if (!result.blockCount) {
            const patterns = [
              `${arch}.block_count`, 'llama.block_count', 'block_count',
              'qwen2moe.block_count', 'qwen2.block_count', 'gpt2.block_count',
              'llm.block_count', 'n_layers', 'qwen3.block_count',
              'qwen3moe.block_count', 'deepseek.block_count',
              'stablelm.block_count', 'falcon.block_count',
              'mpt.block_count', 'refact.block_count'
            ]
            for (const p of patterns) {
              const v = findUint32AfterKey(p)
              if (v !== null && v > 0 && v < 100000) {
                result.blockCount = v
                console.log('[GGUF] Fallback found block_count via key:', p, '=', v)
                break
              }
            }
          }

          // Try various key patterns for context_length
          if (!result.contextLength) {
            const patterns = [
              `${arch}.context_length`, 'llama.context_length', 'context_length',
              'qwen2moe.context_length', 'qwen2.context_length', 'n_ctx',
              'llm.context_length', 'max_context_length', 'max_sequence_length',
              'qwen3.context_length', 'qwen3moe.context_length',
              'deepseek.context_length', 'max_position_embeddings'
            ]
            for (const p of patterns) {
              const v = findUint32AfterKey(p)
              if (v !== null && v > 0 && v < 10000000) {
                result.contextLength = v
                console.log('[GGUF] Fallback found context_length via key:', p, '=', v)
                break
              }
            }
          }

          // Try various key patterns for chat_template
          if (!result.chatTemplate) {
            const patterns = [
              'tokenizer.chat_template', 'chat_template', 'general.chat_template',
              'tokenizer.chat_template_jinja', 'general.chat_template_jinja'
            ]
            for (const p of patterns) {
              const v = findStringAfterKey(p)
              if (v !== null && v.length > 0) {
                result.chatTemplate = v
                console.log('[GGUF] Fallback found chat_template via key:', p, '(len:', v.length, ')')
                break
              }
            }
          }

          // Try expert_count
          if (!result.expertCount) {
            const patterns = [`${arch}.expert_count`, 'llama.expert_count', 'expert_count', 'qwen2moe.expert_count', 'n_experts']
            for (const p of patterns) {
              const v = findUint32AfterKey(p)
              if (v !== null && v > 0 && v < 10000) {
                result.expertCount = v
                console.log('[GGUF] Fallback found expert_count via key:', p, '=', v)
                break
              }
            }
          }

          // Try expert_used_count
          if (!(result as any).expertUsedCount) {
            const patterns = [`${arch}.expert_used_count`, 'llama.expert_used_count', 'expert_used_count', 'qwen2moe.expert_used_count', 'n_experts_used']
            for (const p of patterns) {
              const v = findUint32AfterKey(p)
              if (v !== null && v > 0 && v < 10000) {
                (result as any).expertUsedCount = v
                console.log('[GGUF] Fallback found expert_used_count via key:', p, '=', v)
                break
              }
            }
          }

          // If still no expert_count, check for MoE tensor names in the byte stream
          if (!result.expertCount) {
            if (lowerScan.includes('ffn_gate_ex') || lowerScan.includes('ffn_exp') || lowerScan.includes('expert')) {
              result.isMoe = true
              console.log('[GGUF] Fallback: MoE tensor names detected in byte scan')
            }
          }
        } catch (scanErr) {
          console.log('[GGUF] Fallback byte scan error:', String(scanErr))
        }
      }

      // If expert_count metadata wasn't found, scan tensor names for expert indicators.
      if (result.expertCount === null) {
        // Read tensor info: each is name(gguf_string) + n_dims(u32) + dims(u64*n) + dtype(u32) + offset(u64)
        let expertTensorsFound = 0
        for (let i = 0; i < Math.min(tensorCount, 2000); i++) {
          const tname = await readString()
          if (tname.includes('ffn_gate_ex') || tname.includes('ffn_exp')) expertTensorsFound++
          if (expertTensorsFound > 0) break // one is enough to know it's MoE
          // Skip dims + dtype + offset to advance
          const ndBuf = await readBytes(4)
          const ndims = ndBuf.readUInt32LE(0)
          if (ndims > 0 && ndims < 10) await readBytes(8 * ndims) // dims
          await readBytes(4 + 8) // dtype + offset
        }
        if (expertTensorsFound > 0) {
          result.isMoe = true
          // Can't determine exact count from name scan alone; leave expertCount null
          // but mark isMoe so the UI shows the MoE block with a fallback max.
        }
      } else {
        result.isMoe = result.expertCount > 0
      }
      await fd.close()
      // Cache the extracted metadata + broadcast so the renderer updates
      // its store (and any open CmdParamsEditor) without a second fetch.
      if (modelPath && !result.error) {
        result.schemaVersion = METADATA_SCHEMA_VERSION
        metadataCache[modelPath] = result
        saveMetadataCache()
        const fn = basename(modelPath)
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) {
            win.webContents.send('gguf-metadata-updated', { modelPath, meta: result })
            win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'done' })
          }
        })
      }
      return result
    } catch (err) {
      // Broadcast the error so the renderer can clear the notification.
      if (modelPath) {
        const fn = basename(modelPath)
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('metadata-extracting', { modelPath, name: fn, status: 'error' })
        })
      }
      return { ...result, error: String(err) }
    }
  }
  // ----- Strata model validation -----
  // Every model file is tested against every installed git engine (Strata and
  // its forks), each by the data its own clone ships: its file table when it
  // has one. No architecture is assumed, so a fork that runs other models
  // needs nothing here. While no engine is installed the snapshot we ship
  // stands in for the default Strata, so a model still shows what Strata
  // would say about it.
  // `dir` is the engine's source folder (where strata.py is) and `epoch` changes when the engine
  // is updated or gets its Python environment: what the engine says about a pack is asked again then.
  interface StrataEngineData { key: string; table: StrataTable | null; hash: string; dir: string | null; epoch: string; custom: boolean }
  const strataTableCache = new Map<string, { stamp: number; table: StrataTable; hash: string }>()
  function readStrataTable(file: string): { table: StrataTable; hash: string } | null {
    try {
      const stamp = statSync(file).mtimeMs
      const hit = strataTableCache.get(file)
      if (hit && hit.stamp === stamp) return hit
      const table = JSON.parse(readFileSync(file, 'utf-8')) as StrataTable
      const entry = { stamp, table, hash: strataTableHash(table) }
      strataTableCache.set(file, entry)
      return entry
    } catch {
      return null
    }
  }
  // Whether an engine's setup.py has --custom-label (Strata 0.2.23 and later), read again when the file changes.
  const strataCustomCache = new Map<string, { stamp: number; custom: boolean }>()
  function setupTakesCustomLabel(dir: string): boolean {
    const file = join(dir, 'setup.py')
    try {
      const stamp = statSync(file).mtimeMs
      const hit = strataCustomCache.get(file)
      if (hit && hit.stamp === stamp) return hit.custom
      const custom = readFileSync(file, 'utf-8').includes('"--custom-label"')
      strataCustomCache.set(file, { stamp, custom })
      return custom
    } catch {
      return false
    }
  }
  async function installedStrataEngines(): Promise<StrataEngineData[]> {
    const bundled = app.isPackaged
      ? join(process.resourcesPath, 'resources', 'strata-fingerprints.json')
      : join(process.cwd(), 'resources', 'strata-fingerprints.json')
    const engines: StrataEngineData[] = []
    const s = await loadSettings()
    for (const t of s.trackedBackends) {
      if (!isStrataGit(t)) continue
      const clone = await findGitEngineClone(t)
      if (!clone) continue
      const own = join(strataSourceDir(clone), 'data', 'gguf_fingerprints.json')
      // Only the default Strata falls back to the snapshot: another fork's
      // models are not the ones the snapshot lists.
      const file = existsSync(own) ? own : t.id === 'strata' ? bundled : null
      const read = file ? readStrataTable(file) : null
      const dir = strataSourceDir(clone)
      let setupStamp = '-'
      try { setupStamp = String(statSync(join(dir, 'setup.py')).mtimeMs) } catch {}
      engines.push({ key: t.folderName, table: read?.table ?? null, hash: read?.hash ?? 'none', dir, epoch: `${setupStamp}:${existsSync(venvPython(dir)) ? 'env' : 'noenv'}`, custom: setupTakesCustomLabel(dir) })
    }
    if (engines.length === 0) {
      const read = readStrataTable(bundled)
      engines.push({ key: '', table: read?.table ?? null, hash: read?.hash ?? 'none', dir: null, epoch: '-', custom: false })
    }
    return engines
  }

  // One model at a time: each reads every tensor header of its shards.
  let strataQueue: Promise<unknown> = Promise.resolve()
  const strataFingerprints = new Map<string, { stamp: string; fp: StrataFingerprint | null }>()
  async function fingerprintCached(modelPath: string): Promise<StrataFingerprint | null> {
    const st = statSync(modelPath)
    const stamp = `${st.size}:${st.mtimeMs}`
    const hit = strataFingerprints.get(modelPath)
    if (hit && hit.stamp === stamp) return hit.fp
    const fp = await fingerprintGguf(modelPath)
    // An incomplete set (null) is not kept: its missing shards may arrive.
    if (fp) strataFingerprints.set(modelPath, { stamp, fp })
    return fp
  }

  // The families and variants one installed engine offers (its Template's
  // Model Family and Variant dropdowns), from its own file table and setup.py.
  // `modules` are the strata_control files the parse read; a change to one of them is a change to the catalog.
  const strataCatalogCache = new Map<string, { stamp: string; modules: string[]; catalog: StrataCatalog }>()
  async function strataCatalogFor(backendKey: string): Promise<StrataCatalog> {
    const bundled = app.isPackaged
      ? join(process.resourcesPath, 'resources', 'strata-fingerprints.json')
      : join(process.cwd(), 'resources', 'strata-fingerprints.json')
    const s = await loadSettings()
    let clone: string | null = null
    let isDefault = false
    for (const t of s.trackedBackends) {
      if (!isStrataGit(t) || t.folderName !== backendKey) continue
      clone = await findGitEngineClone(t)
      isDefault = t.id === 'strata'
    }
    const own = clone ? join(strataSourceDir(clone), 'data', 'gguf_fingerprints.json') : null
    const tableFile = own && existsSync(own) ? own : (!clone || isDefault) ? bundled : null
    const setupFile = clone ? join(strataSourceDir(clone), 'setup.py') : null
    const mtime = (f: string | null) => { try { return f ? String(statSync(f).mtimeMs) : '-' } catch { return '-' } }
    const stampOf = (modules: string[]) => `${clone}|${[tableFile, setupFile, ...modules].map(mtime).join('|')}`
    const hit = strataCatalogCache.get(backendKey)
    if (hit && hit.stamp === stampOf(hit.modules)) return hit.catalog
    let setupPy: string | null = null
    try { if (setupFile) setupPy = readFileSync(setupFile, 'utf-8') } catch {}
    const modules: string[] = []
    const read = clone ? strataModuleReader(clone) : undefined
    const readModule = read ? (name: string) => { const f = strataModuleFile(clone!, name); if (f) modules.push(f); return read(name) } : undefined
    const catalog = parseStrataCatalog(setupPy, tableFile ? readStrataTable(tableFile)?.table ?? null : null, readModule)
    strataCatalogCache.set(backendKey, { stamp: stampOf(modules), modules, catalog })
    return catalog
  }
  ipcMain.handle('get-strata-catalog', async (_e, backendKey: string) => strataCatalogFor(backendKey || ''))

  // Adds (or refreshes) meta.strataEngines / meta.strata for a model: one
  // verdict per installed engine, recomputed only for an engine whose table
  // changed since (a Strata update) and for engines installed since.
  function withStrataInfo(modelPath: string, meta: any, engines?: StrataEngineData[]): Promise<any> {
    if (!modelPath || !meta || meta.error || isMmprojFile(basename(modelPath)) || isBasaltFile(modelPath) || isRadFile(modelPath)) return Promise.resolve(meta)
    const run = strataQueue.then(() => computeStrataInfo(modelPath, meta, engines))
    strataQueue = run.catch(() => {})
    return run
  }

  // Strata's own format is a supported kind of file, so a readable pack always has a verdict. When the
  // engine can look at the file itself, what it says wins: a fork may run other packs, or fewer.
  async function strataPackVerdictFor(modelPath: string, meta: any, e: StrataEngineData): Promise<StrataVerdict> {
    const facts = meta.strataPack as { family: string | null } | undefined
    const baseline = strataPackBaseline({ name: basename(modelPath), size: statSync(modelPath).size, family: facts?.family ?? null })
    const plan = e.dir ? await strataImportPlan(e.dir, modelPath) : null
    return plan ? strataVerdictFromPlan(plan) : baseline
  }

  // The file table lists the files of the architectures it was made from. A model-specific family
  // (Qwen4, Hy4, ...) is not in it, or shares an architecture name with one that is, so a file whose
  // name matches a variant of a family the engine's own setup.py declares is placed by that name.
  async function verdictWithNames(fp: StrataFingerprint, e: StrataEngineData, modelPath: string): Promise<StrataVerdict> {
    const v = strataVerdict(fp, e.table as StrataTable)
    if (v.kind === 'known') return v
    return strataVerdictWithName(v, basename(modelPath), (await strataCatalogFor(e.key)).families)
  }

  async function computeStrataInfo(modelPath: string, meta: any, given?: StrataEngineData[]): Promise<any> {
    try {
      const engines = given ?? await installedStrataEngines()
      const have: Record<string, StrataModelInfo> = meta.strataEngines ?? {}
      // A pack is judged by the engine itself, so its verdict goes stale with the engine, not with the table.
      const pack = isStrataPackFile(modelPath)
      const stampOf = (e: StrataEngineData) => (pack ? `${e.hash}:pack:${e.epoch}` : `${e.hash}:${e.epoch}`) + (e.custom ? '+custom' : '')
      const upToDate = engines.length === Object.keys(have).length && engines.every(e => have[e.key]?.tableHash === stampOf(e))
      // What the model weighs, for the memory estimate: a pack's comes with its metadata; a GGUF's
      // comes from the tensor tables of all its shards, so it waits (null) for a set that is still
      // downloading and is looked at again once every shard is there.
      const setComplete = !meta.shardsTotal || meta.shardsPresent === meta.shardsTotal
      const needWeights = !pack && (meta.strataWeights === undefined || (meta.strataWeights === null && setComplete) || (meta.strataWeights?.source === 'gguf' && meta.strataWeights.pleBytes === undefined))
      if (upToDate && meta.strata && !needWeights) return meta
      const next: Record<string, StrataModelInfo> = {}
      let fp: StrataFingerprint | null | undefined
      let weightsChanged = false
      if (needWeights) {
        fp = await fingerprintCached(modelPath)
        const w = fp ? strataWeightsFromFingerprint(fp) : null
        weightsChanged = meta.strataWeights === undefined || JSON.stringify(w) !== JSON.stringify(meta.strataWeights)
        meta.strataWeights = w
      }
      for (const e of engines) {
        if (have[e.key]?.tableHash === stampOf(e)) { next[e.key] = have[e.key]; continue }
        if (pack) { next[e.key] = { ...(await strataPackVerdictFor(modelPath, meta, e)), tableHash: stampOf(e), customBuilds: e.custom }; continue }
        if (!e.table) { next[e.key] = { ...STRATA_NO_TABLE, tableHash: stampOf(e), customBuilds: e.custom }; continue }
        if (fp === undefined) fp = await fingerprintCached(modelPath)
        next[e.key] = fp
          ? { ...(await verdictWithNames(fp, e, modelPath)), tableHash: stampOf(e), customBuilds: e.custom }
          // The marker makes the next request look again: the shards may have arrived.
          : { kind: 'unverified', detail: 'Some shards of this model are missing next to this file, so it cannot be checked.', tableHash: `${e.hash}:incomplete` }
      }
      const best = bestStrataInfo(next)
      const changed = weightsChanged || JSON.stringify(have) !== JSON.stringify(next)
      meta.strataEngines = next
      meta.strata = best ? { ...best.info, engineKey: best.key } : undefined
      metadataCache[modelPath] = meta
      if (changed) {
        saveMetadataCache()
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('gguf-metadata-updated', { modelPath, meta })
        })
      }
    } catch (err) {
      // A file that is not a readable GGUF simply has no verdict.
      console.error('[strata] could not fingerprint', modelPath, err)
    }
    return meta
  }

  async function getGgufMetadataImpl(modelPath: string) {
    return withStrataInfo(modelPath, await extractGgufMetadataImpl(modelPath))
  }

  // Brings every cached model up to date with the installed engines' tables
  // (entries cached before this existed, a Strata update, an engine installed
  // or removed).
  let strataRefreshRunning = false
  async function refreshStrataVerdicts(): Promise<void> {
    if (strataRefreshRunning) return
    strataRefreshRunning = true
    try {
      const engines = await installedStrataEngines()
      for (const path of Object.keys(metadataCache)) {
        if (!existsSync(path)) continue
        // A split model's size and shard count may have moved since it was cached.
        await withStrataInfo(path, await refreshShardedSize(path, metadataCache[path]), engines)
      }
    } finally {
      strataRefreshRunning = false
    }
  }

  ipcMain.handle('get-gguf-metadata', async (_e, modelPath: string) => getGgufMetadataImpl(modelPath))

  // ----- VRAM telemetry -----
  // GPU detection strategy (in priority order):
  //   1. nvidia-smi            → NVIDIA GPUs (free + total + name, accurate).
  //   2. systeminformation     → AMD / Intel GPUs (name + total VRAM via WMI/PCI).
  //   3. Linux sysfs           → accurate free VRAM for discrete AMD/Intel.
  //   4. Windows GPU Adapter Memory counters → live usage on any vendor.
  // The fallbacks below detect the real vendor + name and report a
  // best-effort free VRAM on non-NVIDIA hardware.
  async function queryGpuAdapterCounterBytes(counter: string): Promise<number | null> {
    const psCmd = 'powershell -NoProfile -NonInteractive -Command '
      + `"(Get-Counter '\\GPU Adapter Memory(*)\\${counter}' -ErrorAction Stop).CounterSamples `
      + '| Measure-Object -Property CookedValue -Sum | Select-Object -ExpandProperty Sum"'
    const out = await new Promise<string | null>((resolve) => {
      exec(psCmd, { timeout: 5000 }, (err, stdout) => {
        if (err) return resolve(null)
        resolve(stdout.trim())
      })
    })
    const n = out ? Number(out) : NaN
    return (!isNaN(n) && n >= 0) ? n : null
  }

  async function getVramInfoImpl() {
    try {
      const isWin = process.platform === 'win32'
      const isLinux = process.platform === 'linux'
      if (!isWin && !isLinux) {
        return { freeVRAMMB: 0, totalVRAMMB: 0, hasNvidia: false, gpuName: null, vendor: null, gpuType: null }
      }

      // --- 1. nvidia-smi (NVIDIA) ---
      const queryNvidiaSmi = async (): Promise<string | null> => {
        return new Promise((resolve) => {
          const cmd = 'nvidia-smi --query-gpu=memory.free,memory.total,name --format=csv,noheader,nounits'
          exec(cmd, { timeout: 5000 }, (err, stdout) => {
            if (err) return resolve(null)
            resolve(stdout.trim())
          })
        })
      }
      const nvidiaOut = await queryNvidiaSmi()
      if (nvidiaOut) {
        const firstLine = nvidiaOut.split('\n')[0].trim()
        const parts = firstLine.split(',').map(s => s.trim())
        if (parts.length >= 3) {
          const free = parseInt(parts[0], 10) || 0
          const total = parseInt(parts[1], 10) || 0
          const name = parts.slice(2).join(',').trim()
          return { freeVRAMMB: free, totalVRAMMB: total, hasNvidia: true, gpuName: name, vendor: 'NVIDIA', gpuType: 'discrete', gpuCount: nvidiaOut.split('\n').filter((l: string) => l.trim()).length }
        }
      }

      // --- 2. No NVIDIA GPU — detect AMD / Intel via systeminformation ---
      let si: any = null
      try { si = (await import('systeminformation')).default } catch { si = null }
      if (si) {
        let controllers: any[] = []
        try { const g = await si.graphics(); controllers = g.controllers || [] } catch {}
        // Pick the "best" controller: prefer discrete (NVIDIA/AMD/ATI) over Intel
        // integrated, then the one with the highest reported VRAM.
        let best: any = null
        const isDiscrete = (vendor: string) => {
          const v = (vendor || '').toLowerCase()
          return v.includes('nvidia') || v.includes('amd') || v.includes('advanced micro') || v.includes('ati') || v.includes('radeon')
        }
        for (const c of controllers) {
          if (!best) { best = c; continue }
          const cDiscrete = isDiscrete(c.vendor || '') || isDiscrete(c.model || '')
          const bDiscrete = isDiscrete(best.vendor || '') || isDiscrete(best.model || '')
          if (cDiscrete && !bDiscrete) { best = c; continue }
          if (cDiscrete === bDiscrete && (c.vram || 0) > (best.vram || 0)) { best = c; continue }
        }
        if (best) {
          const vendorStr = `${best.vendor || ''} ${best.model || ''}`.toLowerCase()
          let vendor = 'Other'
          let gpuType: string | null = 'discrete'
          if (vendorStr.includes('nvidia')) vendor = 'NVIDIA'
          else if (vendorStr.includes('amd') || vendorStr.includes('advanced micro') || vendorStr.includes('ati') || vendorStr.includes('radeon')) vendor = 'AMD'
          else if (vendorStr.includes('intel')) { vendor = 'Intel'; gpuType = 'integrated' }

          let totalVRAMMB = Math.round(Number(best.vram) || 0)  // systeminformation reports vram in MB
          let freeVRAMMB = 0
          // A live source can legitimately report zero free VRAM, which must
          // not be confused with "no source available": the static estimate
          // below would then invent headroom on a GPU that is genuinely full.
          let liveVRAMMeasured = false

          // --- 3. Linux sysfs: accurate free VRAM for discrete AMD/Intel ---
          // mem_info_vram_total/mem_info_vram_used is a generic DRM/TTM
          // sysfs interface, not amdgpu-specific -- Intel's i915/xe driver
          // exposes the same two files at the same path for discrete Arc
          // cards. (Intel also has a newer lmem_total_bytes/lmem_avail_bytes
          // pair, but that's still an unmerged kernel RFC as of mid-2025 --
          // not reliably present, so it's not used here.) Integrated Intel
          // GPUs have neither file and fall through to the static estimate
          // below, same as any other vendor/driver without a live source.
          if (isLinux && (vendor === 'AMD' || vendor === 'Intel')) {
            try {
              const drmEntries = readdirSync('/sys/class/drm').filter(d => /^card\d+$/.test(d))
              let foundSys = false
              for (const d of drmEntries) {
                const totalPath = `/sys/class/drm/${d}/device/mem_info_vram_total`
                const usedPath = `/sys/class/drm/${d}/device/mem_info_vram_used`
                if (existsSync(totalPath) && existsSync(usedPath)) {
                  const t = parseInt(readFileSync(totalPath, 'utf8').trim(), 10)
                  const u = parseInt(readFileSync(usedPath, 'utf8').trim(), 10)
                  if (!isNaN(t) && t > 0) {
                    totalVRAMMB = Math.round(t / (1024 * 1024))
                    freeVRAMMB = Math.max(0, Math.round((t - (isNaN(u) ? 0 : u)) / (1024 * 1024)))
                    liveVRAMMeasured = true
                    foundSys = true
                    break
                  }
                }
              }
              if (!foundSys) console.log(`[VRAM] ${vendor} mem_info_vram sysfs not found, using systeminformation vram`)
            } catch (e) { console.log('[VRAM] sysfs read error:', String(e)) }
          }

          // --- 4. Windows: live GPU usage via the built-in "GPU Adapter
          // Memory" performance counters (Windows 10+, vendor-agnostic --
          // works for AMD/Intel same as NVIDIA, unlike nvidia-smi/amdgpu
          // sysfs above). The two counters measure different pools and must
          // not be conflated. "Dedicated Usage" is the physical dedicated
          // VRAM in use, including driver-internal allocations: ROCm/Vulkan
          // keep model weights resident inside the driver, outside the
          // per-process WDDM commit path, so "Total Committed" alone misses
          // most of what actually occupies the card.
          if (isWin && !liveVRAMMeasured && totalVRAMMB > 0) {
            try {
              const dedicatedBytes = await queryGpuAdapterCounterBytes('Dedicated Usage')
              if (dedicatedBytes !== null) {
                liveVRAMMeasured = true
                const dedicatedMB = Math.round(dedicatedBytes / (1024 * 1024))
                freeVRAMMB = Math.max(0, totalVRAMMB - Math.min(dedicatedMB, totalVRAMMB))
              } else {
                // Dedicated Usage not published (older builds/drivers): the
                // committed total clamped to the dedicated aperture is the
                // closest dedicated-VRAM proxy available.
                const committedBytes = await queryGpuAdapterCounterBytes('Total Committed')
                if (committedBytes !== null) {
                  liveVRAMMeasured = true
                  const committedMB = Math.round(committedBytes / (1024 * 1024))
                  freeVRAMMB = Math.max(0, totalVRAMMB - Math.min(committedMB, totalVRAMMB))
                }
              }
            } catch { /* fall through to the static estimate below */ }
          }

          // Last-resort static estimate, only reached when no live source
          // above (nvidia-smi, Linux sysfs, or the Windows GPU Adapter
          // Memory counters) was available at all -- e.g. a VM without the
          // counter, or a permissions issue running PowerShell. It does NOT
          // reflect real usage, so it must not fire when a live source
          // reported a genuinely full GPU: freeVRAMMB == 0 from a real
          // measurement is not the same as "no measurement possible".
          if (!liveVRAMMeasured && totalVRAMMB > 0) {
            freeVRAMMB = Math.round(totalVRAMMB * 0.85)
          }

          const gpuCount = controllers.filter(c => isDiscrete(c.vendor || '') || isDiscrete(c.model || '')).length || 1
          return { freeVRAMMB, totalVRAMMB, hasNvidia: vendor === 'NVIDIA', gpuName: best.model || best.vendor || null, vendor, gpuType, gpuCount }
        }
      }

      return { freeVRAMMB: 0, totalVRAMMB: 0, hasNvidia: false, gpuName: null, vendor: null, gpuType: null }
    } catch (err) {
      return { freeVRAMMB: 0, totalVRAMMB: 0, hasNvidia: false, gpuName: null, vendor: null, gpuType: null, error: String(err) }
    }
  }
  ipcMain.handle('get-vram-info', async () => getVramInfoImpl())

  // ----- System RAM info -----
  // "Available" is what a new allocation can actually get without heavy
  // paging: free pages plus the standby list and other cache that gets
  // reclaimed on demand. System-wide commit charge (Task Manager's
  // "Committed", Linux's Committed_AS) is not a substitute for this --
  // on any real desktop with background apps and a pagefile, total commit
  // routinely sits close to or above physical RAM as a matter of course,
  // because most of that pagefile-backed headroom is never touched
  // simultaneously. Reconstructing "available" by subtracting the full
  // commit charge from physical RAM therefore overcounts memory pressure,
  // and a single large new commitment (loading a big model, whether its
  // weights land in process RAM or in the GPU driver's dedicated-VRAM
  // commit) can push the reconstructed figure to zero while the system
  // is nowhere near actually out of memory.
  //
  // This does mean a large allocation another process has reserved but not
  // yet touched isn't held back from this figure -- if that process later
  // touches it at the same time a model load is competing for RAM, both
  // can still page. There is no live counter, on any platform, that
  // reserves for a promise that has not been kept yet; Task Manager's own
  // "Available" has the identical gap. Treating it as a point-in-time
  // reading to re-poll right before a load, not a number to lock in ahead
  // of time, is the only mitigation that does not also flag ordinary
  // desktops (browsers and IDEs routinely commit far more address space
  // than they ever touch at once) as perpetually low on memory.
  async function getSystemRamImpl() {
    const os = await import('os')
    const total = os.totalmem()
    const totalRAMMB = Math.round(total / (1024 * 1024))
    if (process.platform === 'linux') {
      // MemAvailable is the kernel's own estimate of this same figure --
      // free pages plus reclaimable page cache and slab, minus what the
      // kernel reserves so reclaiming it wouldn't itself cause thrashing.
      // It has been in /proc/meminfo since 3.14 specifically so tools
      // don't have to approximate it from MemFree.
      try {
        const meminfo = readFileSync('/proc/meminfo', 'utf-8')
        const m = meminfo.match(/^MemAvailable:\s+(\d+)\s*kB/m)
        if (m) {
          const availableMB = Number(m[1]) / 1024
          return { totalRAMMB, freeRAMMB: Math.max(0, Math.round(availableMB)) }
        }
      } catch { /* fall through to os.freemem() below */ }
    } else if (process.platform === 'darwin') {
      // macOS doesn't have a Windows/Linux-style static commit LIMIT to
      // measure a charge against -- it manages memory dynamically via
      // compression instead of pre-committing pages, so there's no exact
      // equivalent to subtract. os.freemem() there is still a poor proxy
      // for the same underlying reason as Windows/Linux, though: it counts
      // only strictly-free pages, while macOS deliberately keeps that
      // number near zero (idle RAM becomes file cache) and reclaims
      // inactive/purgeable pages on demand -- so raw free page count reads
      // as "almost full" on a perfectly healthy system. vm_stat's own
      // fields let us approximate what Activity Monitor's memory pressure
      // gauge actually counts as used: anonymous (app-owned) pages, minus
      // purgeable (reclaimable on demand), plus wired (pinned, can't be
      // reclaimed) and compressor-occupied (already paid the compression
      // cost, wouldn't free much back) pages.
      try {
        const psCmd = '/usr/bin/vm_stat'
        const out = await new Promise<string | null>((resolve) => {
          exec(psCmd, { timeout: 5000 }, (err, stdout) => {
            if (err) return resolve(null)
            resolve(stdout)
          })
        })
        if (out) {
          // vm_stat prints its own page size, which differs by
          // architecture (4096 on Intel Macs, 16384 on Apple Silicon) --
          // never assume one.
          const pageSizeMatch = out.match(/page size of (\d+) bytes/)
          const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096
          const grab = (label: string): number => {
            const m = out.match(new RegExp(`${label}:\\s+(\\d+)`))
            return m ? Number(m[1]) : 0
          }
          const usedBytes = (
            grab('Anonymous pages') - grab('Pages purgeable') + grab('Pages wired down') + grab('Pages occupied by compressor')
          ) * pageSize
          if (usedBytes > 0) {
            return { totalRAMMB, freeRAMMB: Math.max(0, Math.round((total - usedBytes) / (1024 * 1024))) }
          }
        }
      } catch { /* fall through to os.freemem() below */ }
    }
    // Windows falls straight through to here: os.freemem() there already
    // reads GlobalMemoryStatusEx's ullAvailPhys, the free+standby+zero sum
    // -- the same definition as \Memory\Available Bytes, so there is
    // nothing a separate live query would add. Linux/macOS land here only
    // if their query above failed (a /proc without MemAvailable, vm_stat
    // missing/unparseable): less accurate under real memory pressure, but
    // always available.
    const free = os.freemem()
    return { totalRAMMB, freeRAMMB: Math.round(free / (1024 * 1024)) }
  }
  ipcMain.handle('get-system-ram', async () => getSystemRamImpl())

  // ----- Model Defaults settings (features 18/19) -----
  ipcMain.handle('get-model-defaults', async () => {
    const s = await loadSettings()
    return s.modelDefaults || {
      autoFitEnabled: true,
      autoFitContextLength: 60000,
      guardrailFreeGB: 0.5
    }
  })
  ipcMain.handle('set-model-defaults', async (_e, defaults: any) => {
    const s = await loadSettings()
    s.modelDefaults = {
      autoFitEnabled: !!defaults.autoFitEnabled,
      // Bumped ceiling from 200 000 → 2 097 152 (2M context era models).
      // Allow 0 (no minimum — defers entirely to the template's own
      // context). Use isNaN, not `|| 60000`, for the fallback — `0 || 60000`
      // would silently discard a deliberately-set 0 (falsy in JS).
      autoFitContextLength: (() => {
        const n = Number(defaults.autoFitContextLength)
        return Math.max(0, Math.min(2097152, isNaN(n) ? 60000 : n))
      })(),
      guardrailFreeGB: (() => {
        const n = Number(defaults.guardrailFreeGB)
        return Math.max(0, isNaN(n) ? 0.5 : Math.min(262144, n))
      })(),
      useCurrentMemState: !!defaults.useCurrentMemState,
      moeOffloadStrategy: (defaults.moeOffloadStrategy === 'max' ? 'max' : 'offload'),
      autoFitUse2xIncrements: !!defaults.autoFitUse2xIncrements,
      autoFitYarnAutoScale: !!defaults.autoFitYarnAutoScale,
      autoEnableMmproj: defaults.autoEnableMmproj !== undefined ? !!defaults.autoEnableMmproj : true,
      mmprojOffloadToRam: defaults.mmprojOffloadToRam !== undefined ? !!defaults.mmprojOffloadToRam : true,
      cpuThreadsOverrideEnabled: !!defaults.cpuThreadsOverrideEnabled,
      // Clamp 0-100, and snap to a whole-core-equivalent isn't possible here
      // (this handler doesn't know physicalCores) — the renderer already
      // snaps before calling this, so just clamp defensively.
      cpuThreadsOverridePercent: Math.max(0, Math.min(100, Number(defaults.cpuThreadsOverridePercent) || 50)),
      parallelOverrideEnabled: !!defaults.parallelOverrideEnabled,
      parallelInferenceMode: (defaults.parallelInferenceMode === 'separate') ? 'separate' : 'unified',
      parallelOverrideValue: Math.max(1, Math.floor(Number(defaults.parallelOverrideValue)) || 4),
      parallelOverrideValueDense: Math.max(1, Math.floor(Number(defaults.parallelOverrideValueDense)) || 4),
      parallelOverrideValueMoe: Math.max(1, Math.floor(Number(defaults.parallelOverrideValueMoe)) || 4),
      defaultContextDense: Math.max(0, Math.min(1048576, Math.floor(Number(defaults.defaultContextDense ?? 32768)) || 0)),
      defaultContextDenseMax: !!(defaults.defaultContextDenseMax ?? false),
      defaultContextMoe: Math.max(0, Math.min(1048576, Math.floor(Number(defaults.defaultContextMoe ?? 65536)) || 0)),
      defaultContextMoeMax: !!(defaults.defaultContextMoeMax ?? true),
      defaultContextDense2x: !!defaults.defaultContextDense2x,
      defaultContextMoe2x: !!defaults.defaultContextMoe2x,
      perfMaxSessions: Math.max(1, Math.min(500, Number(defaults.perfMaxSessions) || 20)),
      autoOpenChatUI: !!defaults.autoOpenChatUI
    }
    await saveSettings(s)
    return { success: true }
  })

  // ----- Launch settings (OS-level startup + Main Template autostart) -----
  ipcMain.handle('get-launch-settings', async () => {
    const s = await loadSettings()
    return { launchOnStartup: !!s.launchOnStartup, autostartMainTemplates: !!s.autostartMainTemplates, keepOpen: !!s.keepOpen }
  })
  ipcMain.handle('set-launch-on-startup', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.launchOnStartup = !!enabled
    await saveSettings(s)
    applyLoginItemSettings(s.launchOnStartup)
    return { success: true }
  })
  ipcMain.handle('set-keep-open', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.keepOpen = !!enabled
    await saveSettings(s)
    if (s.keepOpen) { armWatchdog(); noteRunningEngines() } else disarmWatchdog()
    return { success: true }
  })

  // ----- Data Sync -----
  ipcMain.handle('get-data-sync', () => dataSyncStatus())
  // The data folder is read at startup only, so a change restarts the app.
  ipcMain.handle('set-data-sync', async (_e, config: DataSyncConfig) => {
    const next: DataSyncConfig = { enabled: config?.enabled === true, folder: typeof config?.folder === 'string' && config.folder ? config.folder : null }
    const now = dataSyncStatus()
    const restart = next.enabled !== now.enabled || (next.enabled && next.folder !== now.folder)
    if (next.enabled) {
      const problem = next.folder ? folderProblem(APP_ROOT, next.folder) : 'Pick a folder first.'
      if (problem) return { success: false, error: problem }
    }
    if (restart && runningProcesses.size > 0) return { success: false, error: 'A model is running. Stop it first.' }
    let local: Record<string, unknown> = {}
    try { local = JSON.parse(readFileSync(SETTINGS_PATH, 'utf-8')) } catch { local = { ...(await loadSettings()) } }
    await writeJsonAtomic(SETTINGS_PATH, JSON.stringify({ ...local, dataSync: next }, null, 2))
    if (restart) {
      app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined)
      setTimeout(() => app.quit(), 300)
    }
    return { success: true }
  })
  ipcMain.on('ui-prefs-load', e => { e.returnValue = readUiPrefs() })
  ipcMain.on('ui-prefs-save', (_e, prefs: Record<string, string>) => {
    try { writeUiPrefs(prefs) } catch (err) { console.warn('[data-sync] preferences were not saved:', err) }
  })

  // ----- Tracker card order -----
  ipcMain.handle('reorder-tracked-backends', async (_e, orderedIds: string[]) => {
    const s = await loadSettings()
    const at = (id: string): number => { const i = orderedIds.indexOf(id); return i === -1 ? orderedIds.length : i }
    s.trackedBackends = [...s.trackedBackends].sort((a, b) => at(a.id) - at(b.id))
    await saveSettings(s)
    return { success: true }
  })
  ipcMain.handle('get-harness-order', async () => (await loadSettings()).harnessOrder ?? [])
  ipcMain.handle('set-harness-order', async (_e, order: string[]) => {
    const s = await loadSettings()
    s.harnessOrder = order
    await saveSettings(s)
    return { success: true }
  })

  ipcMain.handle('set-autostart-main-templates', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.autostartMainTemplates = !!enabled
    await saveSettings(s)
    return { success: true }
  })

  // ----- Engine settings (tracker auto-update, Strata) -----
  ipcMain.handle('get-engine-settings', async () => {
    const s = await loadSettings()
    const strata = s.strata ?? { pullBeforeLaunch: false, parallelOverride: null, data: { ...DEFAULT_STRATA_DATA } }
    const resolved = resolveStrataData(strata.data, await resolveMainBackendFolder())
    return {
      autoUpdateTrackedEngines: !!s.autoUpdateTrackedEngines,
      engineCleanup: s.engineCleanup ?? { ...DEFAULT_ENGINE_CLEANUP },
      engineInstallModes: s.engineInstallModes ?? {},
      autoUpdateBuildTools: s.autoUpdateBuildTools !== false,
      buildToolsOnPath: s.buildToolsOnPath === true,
      rocmChannel: (s.rocmChannel === 'nightly' ? 'nightly' : 'stable') as RocmChannel,
      rocmSource: (s.rocmSource === 'pip' ? 'pip' : 'tarball') as RocmSdkSource,
      strata,
      // What Strata will actually use, and what its own settings remember
      // (an existing install may point somewhere else).
      strataDataDir: resolved.dataDir,
      strataRememberedDataDir: readRememberedDataDir(),
      gitAvailable: await gitAvailable()
    }
  })
  // The Template menu's Benchmark and Custom Benchmark: the same run as the benchmark tool, one at a time.
  let benchmarkAbort: AbortController | null = null
  ipcMain.handle('run-benchmark', async (_e, templateId: string, opts?: { prompts?: string[]; promptTokens?: number }) => {
    if (benchmarkAbort) return { success: false, error: 'A benchmark is already running.' }
    const template = listTemplatesImpl().find(t => t.id === templateId)
    if (!template) return { success: false, error: 'That Template no longer exists.' }
    const abort = new AbortController()
    benchmarkAbort = abort
    try {
      const r = await toolBenchmark({ template: template.name, prompts: opts?.prompts, promptTokens: opts?.promptTokens, signal: abort.signal })
      return { success: true, ...r }
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) }
    } finally {
      benchmarkAbort = null
    }
  })
  // Stops the running benchmark: the model it started is stopped and what ran before comes back.
  ipcMain.handle('cancel-benchmark', () => { benchmarkAbort?.abort(); return { success: !!benchmarkAbort } })

  // Settings > Installed Engines: hands an install to the tracker or keeps it by hand.
  //  - To manual: the app never deletes it, and when it is outdated an update installs a new
  //    version beside it.
  //  - To tracked: if the tracker already has a copy of the engine, an unmodified manual copy is
  //    redundant and is deleted; a modified one is refused (nothing of the user's is overwritten);
  //    with no tracked copy it is simply marked, and updates treat it like any other.
  async function setEngineTrackedImpl(buildId: string, tracked: boolean): Promise<{ success: boolean; error?: string; notice?: string; deleted?: boolean }> {
    await listBackendsImpl()
    const b = lastScan.find(x => x.id === buildId)
    if (!b?.installDir || !existsSync(b.installDir)) return { success: false, error: 'That engine is not installed any more.' }
    const changed = (): void => BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
    if (!tracked) {
      await setInstallTracking(b.installDir, false)
      changed()
      return { success: true }
    }
    if (isAppInstall(b.installDir)) return { success: true }
    const same = (x: BackendVersion): boolean => x.id !== b.id && !!x.tracked && x.engine === b.engine && x.backendKey === b.backendKey && (x.backendType ?? null) === (b.backendType ?? null)
    const peers = lastScan.filter(same)
    if (peers.length > 0) {
      const facts = await installFacts(b)
      const isClone = existsSync(join(b.installDir, '.git'))
      let redundant: boolean
      if (isClone) {
        if (facts.dirty) return { success: false, error: `${b.displayName} has changes of its own (git status is not empty), so it is a custom engine and was left as it is. Commit or discard its changes, or delete the tracked copy (${peers[0].path}), then try again.` }
        redundant = true
      } else {
        const twin = peers.find(x => x.version === b.version)
        if (twin && (await installFacts(twin)).fingerprint !== facts.fingerprint) {
          return { success: false, error: `${b.displayName} differs from the tracked copy of the same version (${twin.path}), so it is a custom engine and was left as it is.` }
        }
        redundant = !!twin
      }
      if (redundant) {
        if (isEngineRunningFrom(b.path)) return { success: false, error: 'A model is running from this install. Stop it first.' }
        if (!isSafePath(b.rootDir, b.installDir)) return { success: false, error: 'Refusing to delete a folder outside the engines folder.' }
        await rmrf(b.installDir)
        changed()
        return { success: true, deleted: true, notice: `${b.displayName} had no changes and the tracker already has ${peers[0].displayName}, so the copy was deleted and the tracked one is used.` }
      }
    }
    await setInstallTracking(b.installDir, true)
    const deleted = await sweepOldEngineVersions()
    changed()
    const s = await loadSettings()
    const notice = !s.trackedBackends.some(t => t.folderName === b.backendKey)
      ? `${b.backendKey} is not in the Engine Tracker yet, so nothing updates it. Add its repository there.`
      : deleted.some(d => d.endsWith(`/${b.name}`)) ? `${b.displayName} is older than the newest installed version and was removed the way an outdated tracked engine is.` : undefined
    return { success: true, deleted: deleted.some(d => d.endsWith(`/${b.name}`)), notice }
  }
  ipcMain.handle('set-engine-tracked', (_e, buildId: string, tracked: boolean) => setEngineTrackedImpl(buildId, tracked))
  ipcMain.handle('set-engine-cleanup', async (_e, patch: Partial<EngineCleanupSettings>) => {
    const s = await loadSettings()
    const before = s.engineCleanup ?? { ...DEFAULT_ENGINE_CLEANUP }
    const next: EngineCleanupSettings = { ...before }
    for (const key of ['removeFilesWithTracker', 'keepPinnedVersions', 'keepForManualCleanup'] as const) {
      if (typeof patch?.[key] === 'boolean') next[key] = patch[key]!
    }
    s.engineCleanup = next
    await saveSettings(s)
    // Turning a keep switch off hands what it kept back to the general cleanup.
    const relaxed = (before.keepPinnedVersions && !next.keepPinnedVersions) || (before.keepForManualCleanup && !next.keepForManualCleanup)
    const deleted = relaxed ? await sweepOldEngineVersions() : []
    if (deleted.length) BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted }) })
    return { success: true, settings: next, deleted }
  })
  ipcMain.handle('set-auto-update-tracked-engines', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.autoUpdateTrackedEngines = !!enabled
    await saveSettings(s)
    return { success: true }
  })
  async function setEngineInstallModeImpl(trackedId: string, mode: string): Promise<{ success: boolean }> {
    const s = await loadSettings()
    const t = s.trackedBackends.find(x => x.id === trackedId)
    // A git engine has no choice, except a card engine whose card offers releases.
    if (!t || (t.kind === 'git' && !(isCardGit(t) && engineCardOf(engineOf(t))?.release))) return { success: false }
    s.engineInstallModes = { ...s.engineInstallModes, [trackedId]: mode === 'source' ? 'source' : 'binary' }
    await saveSettings(s)
    return { success: true }
  }
  ipcMain.handle('set-engine-install-mode', (_e, trackedId: string, mode: string) => setEngineInstallModeImpl(trackedId, mode))
  ipcMain.handle('set-rocm-channel', async (_e, channel: string) => {
    const s = await loadSettings()
    s.rocmChannel = channel === 'nightly' ? 'nightly' : 'stable'
    await saveSettings(s)
    buildToolsCache.clear()
    return { success: true }
  })
  ipcMain.handle('set-rocm-source', async (_e, source: string) => {
    const s = await loadSettings()
    s.rocmSource = source === 'pip' ? 'pip' : 'tarball'
    await saveSettings(s)
    buildToolsCache.clear()
    return { success: true }
  })
  ipcMain.handle('set-auto-update-build-tools', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.autoUpdateBuildTools = !!enabled
    await saveSettings(s)
    return { success: true }
  })
  ipcMain.handle('set-build-tools-on-path', async (_e, enabled: boolean) => {
    const s = await loadSettings()
    s.buildToolsOnPath = !!enabled
    await saveSettings(s)
    const error = await syncBuildToolsPath(true)
    return error ? { success: false, error } : { success: true }
  })
  ipcMain.handle('set-strata-settings', async (_e, patch: Partial<StrataSettings> & { data?: Partial<StrataSettings['data']> }) => {
    const s = await loadSettings()
    const cur = s.strata ?? { pullBeforeLaunch: false, parallelOverride: null, data: { ...DEFAULT_STRATA_DATA } }
    s.strata = migrateStrataSettings({
      pullBeforeLaunch: patch?.pullBeforeLaunch ?? cur.pullBeforeLaunch,
      parallelOverride: patch && 'parallelOverride' in patch ? patch.parallelOverride : cur.parallelOverride,
      data: { ...cur.data, ...(patch?.data || {}) }
    })
    await saveSettings(s)
    return { success: true }
  })
  ipcMain.handle('pick-strata-data-folder', async () => {
    const r = await dialog.showOpenDialog({ title: 'Choose the Strata data folder', properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
  })
  ipcMain.handle('get-engine-overrides', async () => (await loadSettings()).engineOverrides ?? {})
  ipcMain.handle('set-engine-overrides', async (_e, engine: string, values: Record<string, unknown>) => {
    const s = await loadSettings()
    s.engineOverrides = migrateEngineOverrides({ ...(s.engineOverrides ?? {}), [engine]: values })
    await saveSettings(s)
    BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('engine-overrides-changed', s.engineOverrides) })
    return { success: true }
  })
  ipcMain.handle('get-global-engine-backends', async () => (await loadSettings()).globalEngineBackends || {})
  ipcMain.handle('set-global-engine-backend', async (_e, engine: string, backendKey: string | null) => {
    const id = engineOf(engine)
    if (id === 'llama.cpp') return { success: false, error: 'llama.cpp uses the global backend setting' }
    const s = await loadSettings()
    const map = { ...(s.globalEngineBackends || {}) }
    if (backendKey) map[id] = { backendKey }
    else delete map[id]
    s.globalEngineBackends = map
    await saveSettings(s)
    return { success: true }
  })

  // ----- Base URL Override -----
  ipcMain.handle('get-base-url-override', async () => {
    const s = await loadSettings()
    return s.baseUrlOverride || { ...DEFAULT_BASE_URL_OVERRIDE }
  })
  ipcMain.handle('set-base-url-override', async (_e, opts: any) => {
    const s = await loadSettings()
    s.baseUrlOverride = migrateBaseUrlOverride({
      enabled: !!opts?.enabled,
      port: Number(opts?.port) || 1234,
      serveOnLocalNetwork: !!opts?.serveOnLocalNetwork,
      apiKeyEnabled: !!opts?.apiKeyEnabled,
      apiKey: typeof opts?.apiKey === 'string' ? opts.apiKey : ''
    })
    await saveSettings(s)
    return { success: true }
  })

  // ----- Global (default) Backend -----
  // Persisted so "Global default" means the same thing across app restarts
  // and to MCP-triggered actions (template-create with no backend named,
  // template-action start on a template with no backend pinned) — not just
  // whichever backend happened to be index 0 in the last fetched list.
  ipcMain.handle('get-global-backend', async () => {
    const s = await loadSettings()
    return s.globalBackend || null
  })
  ipcMain.handle('set-global-backend', async (_e, backend: { backendKey: string; backendVersion: string; backendType?: string | null } | null) => {
    const s = await loadSettings()
    s.globalBackend = backend && backend.backendKey
      ? { backendKey: backend.backendKey, backendVersion: backend.backendVersion, backendType: backend.backendType ?? null }
      : null
    await saveSettings(s)
    return { success: true }
  })

  // ----- Sampling presets -----
  ipcMain.handle('list-sampling-presets', async () => {
    const s = await loadSettings()
    // Always include the 3 hardcoded presets; merge any user-added ones.
    const hardcoded = getHardcodedPresets()
    const userPresets = (s.samplingPresets || []).filter(p => !hardcoded.find(h => h.id === p.id))
    const all = [...hardcoded, ...userPresets]
    // Determine the starred preset from the persisted starredPresetId.
    // Default to 'lm-studio' only if no star has ever been set.
    const starredId = s.starredPresetId || 'lm-studio'
    let foundStarred = false
    for (const p of all) {
      const isStar = p.id === starredId
      p.isStarred = isStar
      if (isStar) foundStarred = true
    }
    // If the saved starredId no longer exists (e.g. a user preset was deleted),
    // fall back to the first preset so exactly one is always starred.
    if (!foundStarred && all.length > 0) all[0].isStarred = true
    return all
  })
  ipcMain.handle('add-sampling-preset', async (_e, name: string, values: any) => {
    const s = await loadSettings()
    const presets = [...(s.samplingPresets || [])]
    const id = `user-${Date.now()}`
    presets.push({ id, name, isDefault: false, isStarred: false, values })
    s.samplingPresets = presets
    await saveSettings(s)
    return { success: true, preset: { id, name, isDefault: false, isStarred: false, values } }
  })
  ipcMain.handle('delete-sampling-preset', async (_e, id: string) => {
    const s = await loadSettings()
    s.samplingPresets = (s.samplingPresets || []).filter(p => p.id !== id)
    await saveSettings(s)
    return { success: true }
  })
  ipcMain.handle('star-sampling-preset', async (_e, id: string) => {
    const s = await loadSettings()
    // Star in both user presets and hardcoded (hardcoded stored as override flags).
    const userPresets = (s.samplingPresets || []).map(p => ({ ...p, isStarred: p.id === id }))
    s.samplingPresets = userPresets
    s.starredPresetId = id
    await saveSettings(s)
    return { success: true }
  })

  // Apply the persisted theme on startup.
  loadSettings().then(s => applyNativeTheme(s.theme))

  // Re-assert the OS-level login item on every launch (see
  // applyLoginItemSettings) and, once the MCP control layer is ready,
  // silently start every Main Template if the user opted in.
  loadSettings().then(s => applyLoginItemSettings(!!s.launchOnStartup))
  loadSettings().then(s => { if (s.keepOpen) armWatchdog() })

  // ----- Silent automated multi-backend check on startup -----
  // Runs check-all-backends in the background without spawning UI; results are
  // broadcast to all windows so the UpdateBanner / tracker cards can react.
  loadSettings().then(async (s) => {
    if (!s.trackedBackends || s.trackedBackends.length === 0) return
    try {
      // A repo that used to be tracked twice has its installs in two folders.
      const roots = (await backendRoots()).map(r => r.dir)
      for (const t of s.trackedBackends) {
        for (const old of t.legacyFolders ?? []) {
          const report = await mergeEngineFolder(roots, old, t.folderName)
          if (report.failed.length) console.warn(`[engines] could not move ${report.failed.length} item(s) of "${old}" into "${t.folderName}"; they are tried again at the next start`)
        }
      }
      // A git engine (Strata) that another OS installed in this shared engines folder gets
      // an instance for this OS made from that one, once: the launcher would otherwise
      // rebuild the other system's every time. One deleted afterwards stays deleted.
      try {
        const cur = await loadSettings()
        const seeded = new Set(cur.seededGitInstances ?? [])
        let seededAny = false
        for (const t of cur.trackedBackends) {
          const key = `${t.id}:${NATIVE_PLATFORM}`
          if (!isStrataGit(t) || seeded.has(key)) continue
          const hasOwn = (await findGitEngineClone(t)) !== null
          const hasOther = (await backendRoots()).some(r => instanceToCopy(gitEngineInstances(engineDir(r.dir, t.folderName))))
          if (hasOwn || !hasOther) continue
          const made = await createGitEngineInstance(t)
          if (made.success) { seeded.add(key); seededAny = true; console.log(`[engines] made ${t.name} for ${NATIVE_PLATFORM} from ${made.copiedFrom}`) }
          else console.warn(`[engines] could not make ${t.name} for ${NATIVE_PLATFORM}: ${made.error}`)
        }
        if (seededAny) {
          const latest = await loadSettings()
          await saveSettings({ ...latest, seededGitInstances: [...seeded] })
          BrowserWindow.getAllWindows().forEach(win => { if (!win.isDestroyed()) win.webContents.send('backends-changed', { deleted: [] }) })
        }
      } catch (err) { console.warn('[engines] could not check the git engines for this OS:', err) }
      // Optional: install what is outdated. It starts at once instead of after
      // the check below: that check waits on one GitHub request per engine, and
      // a git engine (Strata) has no reason to wait for any of them. Release
      // downloads report progress to the first window, which exists by now.
      let autoUpdate: Promise<unknown> = Promise.resolve()
      if (s.autoUpdateTrackedEngines) {
        const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
        autoUpdate = updateTrackedEnginesImpl(win ? win.webContents : null)
      }
      const checkStartedAt = Date.now()
      const checked = await Promise.all(s.trackedBackends.map(t => fetchTrackedRelease(t)))
      const results = checked.filter(r => (engineSettledAt.get(r.trackedId) ?? 0) < checkStartedAt)
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('backends-checked-silent', { results })
        }
      })
      await autoUpdate
    } catch {}
  })

  // ----- XLM Studio's own update -----
  // A newer commit on the branch this app was built from is built here from source (see appUpdate.ts)
  // and the installer waits until the user installs it. Every few hours, and at start, the branch is
  // looked at; with the switch on, a newer commit is built without asking.
  const appBuildInfo = () => readBuildInfo(app.isPackaged ? join(process.resourcesPath, 'resources', 'build-info.json') : join(process.cwd(), 'resources', 'build-info.json'), app.getVersion())
  type AppUpdatePhase = 'idle' | 'checking' | 'building' | 'ready' | 'error'
  const appUpdate: { phase: AppUpdatePhase; latest: string | null; ready: { commit: string; installer: string } | null; error: string | null; checkedAt: number | null } =
    { phase: 'idle', latest: null, ready: null, error: null, checkedAt: null }
  let appUpdateAbort: AbortController | null = null
  const appUpdateView = async () => {
    const info = appBuildInfo()
    const s = await loadSettings()
    return {
      version: info.version, repo: info.repo, branch: info.branch, current: info.commit,
      latest: appUpdate.latest, behind: !!appUpdate.latest && appUpdate.latest !== info.commit,
      phase: appUpdate.phase, error: appUpdate.error, checkedAt: appUpdate.checkedAt,
      ready: appUpdate.ready && appUpdate.ready.commit !== info.commit ? { commit: appUpdate.ready.commit } : null,
      auto: !!s.appUpdateAuto, canInstall: process.platform !== 'linux' || !!process.env.APPIMAGE
    }
  }
  const announceAppUpdate = async () => sendAllAppUpdate(await appUpdateView())
  const sendAllAppUpdate = (view: unknown) => BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send('app-update-changed', view) })
  const appUpdateLog = (line: string, isApp?: boolean) => sendServerLog({ id: buildLogId('app', 'update'), name: 'XLM Studio update', stream: isApp ? 'app' : 'stdout', line, ts: Date.now() })
  async function loadReadyAppUpdate(): Promise<void> {
    const s = await loadSettings()
    appUpdate.ready = s.appUpdateReady && existsSync(s.appUpdateReady.installer) ? s.appUpdateReady : null
    if (appUpdate.ready) appUpdate.phase = 'ready'
  }
  async function checkAppUpdate(): Promise<void> {
    if (appUpdate.phase === 'checking' || appUpdate.phase === 'building') return
    const info = appBuildInfo()
    appUpdate.phase = 'checking'; appUpdate.error = null
    await announceAppUpdate()
    const r = await latestCommit(info.repo, info.branch)
    appUpdate.checkedAt = Date.now()
    if (r.commit) appUpdate.latest = r.commit
    else appUpdate.error = r.error ?? 'Could not look up the latest commit.'
    appUpdate.phase = appUpdate.ready && appUpdate.ready.commit === appUpdate.latest ? 'ready' : 'idle'
    await announceAppUpdate()
  }
  async function buildAppUpdate(): Promise<{ success: boolean; error?: string }> {
    if (appUpdate.phase === 'building') return { success: false, error: 'Already building.' }
    const info = appBuildInfo()
    const ac = new AbortController()
    appUpdateAbort = ac
    appUpdate.phase = 'building'; appUpdate.error = null
    await announceAppUpdate()
    appUpdateLog(`Building the newest commit of ${info.repo} (${info.branch}) ...`, true)
    const r = await buildAppFromSource(
      {
        repo: info.repo, branch: info.branch, baseDir: join(app.getPath('userData'), 'app-update'),
        // git and Node.js are installed here when the machine has none; nothing to do by hand.
        prepare: async hooks => {
          if (!(await gitAvailable())) {
            hooks.log('git was not found. Installing it ...', true)
            const res = await installBuildTools(['git'], 'install', hooks, await toolsContext())
            if (!res.ok || !(await gitAvailable())) return { ok: false as const, error: res.error ?? 'git was installed but is not visible yet. Restart XLM Studio and try again.' }
          }
          const node = await ensureNode(join(app.getPath('userData'), 'app-update', 'toolchain'), hooks)
          return node.ok ? { ok: true as const, pathFront: node.pathFront } : node
        }
      },
      { log: appUpdateLog, killTree: proc => killProcessTree(proc), signal: ac.signal }
    )
    appUpdateAbort = null
    if (r.ok) {
      appUpdate.ready = r.built
      appUpdate.phase = 'ready'
      appUpdate.latest = r.built.commit
      appUpdateLog(`Built ${r.built.commit.slice(0, 7)}: ${r.built.installer}`, true)
      await saveSettings({ ...(await loadSettings()), appUpdateReady: r.built })
    } else {
      appUpdate.phase = 'idle'
      appUpdate.error = r.error === 'Cancelled' ? null : r.error
      appUpdateLog(r.error === 'Cancelled' ? 'Build cancelled.' : `Build failed: ${r.error}`, true)
    }
    await announceAppUpdate()
    return r.ok ? { success: true } : { success: false, error: r.error }
  }
  async function appUpdateTick(): Promise<void> {
    await checkAppUpdate()
    const info = appBuildInfo()
    const s = await loadSettings()
    if (!s.appUpdateAuto || !appUpdate.latest || appUpdate.latest === info.commit || appUpdate.ready?.commit === appUpdate.latest) return
    await buildAppUpdate()
  }
  void loadReadyAppUpdate().then(announceAppUpdate)
  // A minute after start (the window is up and the engine check has its network first), then every 6 hours.
  setTimeout(() => { void appUpdateTick().catch(() => {}) }, 60 * 1000)
  setInterval(() => { void appUpdateTick().catch(() => {}) }, 6 * 60 * 60 * 1000)
  // Engines get the same periodic look at upstream the app gives itself:
  // with the auto-update switch on, one updated upstream while XLM Studio
  // is running is found and installed without a restart.
  setInterval(() => {
    loadSettings().then(s => s.autoUpdateTrackedEngines ? autoUpdateOutdated() : undefined).catch(() => {})
  }, 60 * 60 * 1000)
  ipcMain.handle('get-app-update', () => appUpdateView())
  ipcMain.handle('check-app-update', async () => { await checkAppUpdate(); return appUpdateView() })
  ipcMain.handle('build-app-update', () => buildAppUpdate())
  ipcMain.handle('cancel-app-update', () => { appUpdateAbort?.abort(); return { success: true } })
  ipcMain.handle('set-app-update-auto', async (_e, on: boolean) => {
    await saveSettings({ ...(await loadSettings()), appUpdateAuto: !!on })
    if (on) void appUpdateTick().catch(() => {})
    return appUpdateView()
  })
  // Starts the built installer without a window and quits; the new version opens by itself when the
  // installer is done (see silentInstallPlan).
  async function startSilentInstall(installer: string): Promise<{ success: boolean; error?: string }> {
    const plan = silentInstallPlan(process.platform, installer, { appImage: process.env.APPIMAGE, execPath: process.execPath, pid: process.pid })
    if ('error' in plan) return { success: false, error: plan.error }
    try {
      const detached = (cmd: string, args: string[]) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref()
      if (plan.kind === 'replace-file') {
        await fsPromises.copyFile(plan.from, `${plan.to}.new`)
        await fsPromises.chmod(`${plan.to}.new`, 0o755)
        await fsPromises.rename(`${plan.to}.new`, plan.to)
        detached(plan.then.cmd, plan.then.args)
      } else {
        detached(plan.cmd, plan.args)
      }
      setTimeout(() => app.quit(), 300)
      return { success: true }
    } catch (err) {
      return { success: false, error: (err as Error).message }
    }
  }
  // With "Update automatically" on, an update that was built is installed the next time XLM Studio
  // starts, as GitHub Desktop does: the app starts, swaps itself for the new version and opens that.
  async function applyReadyAppUpdateAtStart(): Promise<void> {
    if (!app.isPackaged) return
    const s = await loadSettings()
    const ready = s.appUpdateReady
    if (!s.appUpdateAuto || !ready || !existsSync(ready.installer)) return
    if (ready.commit === appBuildInfo().commit || ready.commit === s.appUpdateTried) return
    await saveSettings({ ...s, appUpdateTried: ready.commit })
    const r = await startSilentInstall(ready.installer)
    if (!r.success) { appUpdate.error = `The update could not be installed: ${r.error}`; await announceAppUpdate() }
  }
  ipcMain.handle('install-app-update', async () => {
    const ready = appUpdate.ready
    if (!ready || !existsSync(ready.installer)) return { success: false, error: 'There is no built update to install.' }
    if (runningProcesses.size > 0) return { success: false, error: 'A model is running. Stop it first.' }
    return startSilentInstall(ready.installer)
  })
  void applyReadyAppUpdateAtStart().catch(() => {})

  // ----- Harness Manager -----
  const harnessManager = initHarnessManager({
    loadSettings,
    saveSettings,
    listTemplates: listTemplatesImpl,
    modelInfo: async modelPath => {
      // The header alone: the Strata verdict that get-gguf-metadata adds isn't needed.
      const meta = await extractGgufMetadataImpl(modelPath)
      const n = Number(meta?.contextLength)
      return { context: n > 0 ? n : null, chatTemplate: typeof meta?.chatTemplate === 'string' ? meta.chatTemplate : null }
    },
    templatesDir: TEMPLATES_DIR,
    dshBridge: () => {
      const agentsDir = join(APP_ROOT, 'agents')
      const file = join(agentsDir, 'dsh-bridge.mjs')
      let had = ''
      try { had = readFileSync(file, 'utf-8') } catch { /* first time */ }
      if (had !== dshBridgeSource) {
        mkdirSync(agentsDir, { recursive: true })
        writeFileSync(file, dshBridgeSource)
      }
      return { module: pathToFileURL(file).href, agentsDir }
    },
    log: ({ id, name, line, app }) => {
      sendServerLog({ id, name, stream: app ? 'app' : 'stdout', line, ts: Date.now() })
    }
  })
  harnessSync = () => harnessManager.scheduleSync()
  void harnessManager.startup().catch(err => console.warn('[harnesses] startup failed:', err))

  // ----- MCP server / control API / skill layer -----
  registerMcpHandlers()
  initMcpLayer(APP_ROOT, {
    loadFullSettings: loadSettings,
    saveFullSettings: saveSettings,
    loadSettings,
    saveSettings,
    listTemplates: listTemplatesImpl,
    saveTemplate: saveTemplateImpl,
    deleteTemplate: deleteTemplateImpl,
    listModels: listModelsImpl,
    listBackends: listBackendsImpl,
    listTrackedBackends: listTrackedBackendsImpl,
    engineOps: {
      install: async (link, opts) => {
        const found = await findTrackedEntry(link)
        let t = found.tracked
        if (!t) {
          // A link that is not in the tracker yet is added first; one no engine card recognises is refused.
          const added = await addTrackedFromLink(link)
          if (!added.success || !added.tracked) return { success: false, error: added.error ?? 'Could not add that repository.', message: added.error ?? '' }
          t = added.tracked
        }
        return installTrackedEngineImpl(t.id, opts)
      },
      remove: async (wanted, scope) => {
        const found = await findTrackedEntry(wanted)
        if (!found.tracked) return { success: false, error: `No tracked engine matches "${wanted}". Tracked: ${found.candidates.join('; ') || 'none'}.`, message: '' }
        const t = found.tracked
        const parts: string[] = []
        if (scope === 'disk' || scope === 'both') {
          const files = await removeEngineFilesChecked(t)
          if (!files.success) return { success: false, error: files.error, message: '' }
          parts.push(`Deleted ${files.removed} folder(s) the app installed${files.kept ? `; kept ${files.kept} that were placed by hand or belong to another system` : ''}.`)
        }
        if (scope === 'tracker' || scope === 'both') {
          const r = await removeTrackerEntry(t.id)
          if (!r.success) return { success: false, error: r.error, message: parts.join(' ') }
          parts.push(`Removed ${t.name} from the Engine Tracker.`)
        }
        return { success: true, message: parts.join(' ') }
      },
      setTracking: async (buildId, tracked) => {
        const r = await setEngineTrackedImpl(buildId, tracked)
        return { success: r.success, error: r.error, message: r.notice ?? (r.deleted ? 'The copy was deleted.' : `Now ${tracked ? 'tracked: the Engine Tracker keeps it up to date' : 'manual: it is never deleted automatically'}.`) }
      },
      setMode: async (wanted, mode) => {
        const found = await findTrackedEntry(wanted)
        if (!found.tracked) return { success: false, error: `No tracked engine matches "${wanted}". Tracked: ${found.candidates.join('; ') || 'none'}.`, message: '' }
        const r = await setEngineInstallModeImpl(found.tracked.id, mode === 'build' ? 'source' : 'binary')
        return r.success ? { success: true, message: `${found.tracked.name} now installs by ${mode === 'build' ? 'building from source' : 'downloading releases'}.` } : { success: false, error: `${found.tracked.name} has no choice of install method.`, message: '' }
      }
    },
    folderOps: folderOpsImpl,
    getCpuInfo: getCpuInfoImpl,
    getVramInfo: getVramInfoImpl,
    getSystemRam: getSystemRamImpl,
    getGgufMetadata: getGgufMetadataImpl,
    detectSpeculation: detectSpeculationImpl,
    getCachedMetadata: (modelPath: string) => {
      const cached = metadataCache[modelPath]
      return cached && cached.schemaVersion === METADATA_SCHEMA_VERSION ? cached : null
    },
    getCommands: getCommandsImpl,
    runModel: runModelImpl,
    stopModel: stopModelImpl,
    isRunning: (templateId: string) => {
      const entry = runningProcesses.get(templateId)
      return entry ? { running: true, port: entry.port, enginePort: entry.enginePort } : { running: false }
    },
    agentAction,
    messaging: () => (agentHub && carriers ? { hub: agentHub, roster: carriers.roster } : null),
    pauseQueue: () => reverseProxy?.queue.pause() ?? (() => {}),
    clearQueueModels: async () => { await reverseProxy?.queue.vacate(null) },
    queue: {
      enabled: async () => (await loadSettings()).reverseProxy !== false,
      status: async () => {
        const s = await reverseProxyStatus()
        return { ...s.queue, soleRun: s.soleRun, running: [...runningProcesses.values()].map(r => r.templateName) }
      },
      wait: (o: { minutes?: number; template?: string; soleRun?: boolean }) => reverseProxy!.queue.startWait(o),
      release: (o: { restore?: boolean }) => reverseProxy!.queue.releaseWait(o),
      soleRun: setSoleRun
    },
    getOverridePort,
    readCardGuide: async (example?: string) => readCardGuide(cardSkillSources(), await cardSkillMachine(), example),
    cardMaterial: async () => ({ sources: cardSkillSources(), machine: await cardSkillMachine() }),
    readLogs: allLogs,
    getSessionSpeeds: (templateId: string) => {
      try {
        const fp = join(TEMPLATES_DIR, `${templateId}.json`)
        if (!existsSync(fp)) return { firstTps: null, avgTps: null }
        const t = JSON.parse(readFileSync(fp, 'utf-8'))
        return { firstTps: t.lastSessionFirstTps ?? null, avgTps: t.lastSessionAvgTps ?? null }
      } catch { return { firstTps: null, avgTps: null } }
    }
  }).catch(err => console.error('[mcp] Failed to initialize MCP layer:', err))
    .then(async () => {
      // Best-effort: start every Main Template (mainForPort) once the
      // control layer (runModel + friends) is wired up, if the user opted
      // in. One failing template must not block the others.
      const s = await loadSettings()
      // Engines a killed app left behind still hold the memory and the ports.
      if (s.keepOpen) killLeftoverEngines()
      proxyStarted = true
      await reverseProxy!.sync()
      carriers!.start()
      agentHub!.resume()
      if (!s.autostartMainTemplates) return
      const mains = listTemplatesImpl().filter(t => t.mainForPort === true)
      for (const t of mains) {
        try {
          await toolTemplateAction({ template: t.id, action: 'start' }, { internal: true })
        } catch (err) {
          console.error(`[startup] Failed to autostart Main Template "${t.name}":`, err)
        }
      }
    })
}

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------
// Read a 64-bit little-endian unsigned integer from a Buffer at the given offset.
// Returns a BigInt-safe number (may lose precision above 2^53, which is fine for
// GGUF counts).
function readU64(buf: Buffer, offset: number): bigint {
  return buf.readBigUInt64LE(offset)
}

// The 3 hardcoded, immutable sampling presets.
function getHardcodedPresets(): any[] {
  // NOTE: isStarred is always false here on purpose. The starred preset is
  // determined by the persisted `starredPresetId` in settings.json, applied
  // at list time — a hardcoded isStarred:true here would override the saved
  // star on every relaunch.
  return [
    {
      id: 'lm-studio',
      name: 'LM Studio',
      isDefault: true,
      isStarred: false,
      values: { temperature: 0.8, topK: 40, topP: 0.95, minP: 0.05, repeatPenalty: 1.1, presencePenalty: 0.0 }
    },
    {
      id: 'qwen-thinking',
      name: 'Qwen Thinking',
      isDefault: true,
      isStarred: false,
      values: { temperature: 1.0, topP: 0.95, topK: 20, minP: 0.0, presencePenalty: 0.0, repeatPenalty: 1.0 }
    },
    {
      id: 'qwen-instruct',
      name: 'Qwen Instruct (Non-Thinking)',
      isDefault: true,
      isStarred: false,
      values: { temperature: 0.7, topP: 0.80, topK: 20, minP: 0.0, presencePenalty: 1.5, repeatPenalty: 1.0 }
    }
  ]
}

function sortExternalFolders(folders: string[], mainFolder: string | null): string[] {
  // Main (starred) folder first, then the rest sorted alphabetically by basename.
  const main = mainFolder && folders.includes(mainFolder) ? mainFolder : null
  const rest = folders.filter(f => f !== main).sort((a, b) => {
    const na = basename(a).toLowerCase()
    const nb = basename(b).toLowerCase()
    return na.localeCompare(nb)
  })
  return main ? [main, ...rest] : rest
}

function appShouldUseDarkBackground(): boolean {
  try {
    const s: any = readSharedSettings() ?? (existsSync(SETTINGS_PATH) ? JSON.parse(readFileSync(SETTINGS_PATH, 'utf-8')) : null)
    const theme = s?.theme
    if (theme === 'dark') return true
    if (theme === 'light') return false
    return nativeTheme.shouldUseDarkColors
  } catch {
    return true // fallback to dark
  }
}

function applyNativeTheme(theme: ThemePref): void {
  try {
    if (theme === 'dark') nativeTheme.themeSource = 'dark'
    else if (theme === 'light') nativeTheme.themeSource = 'light'
    else nativeTheme.themeSource = 'system'
  } catch {}
}
