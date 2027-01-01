import type {
  Template, TemplateFolder, BackendVersion, CommandsSchema, ReleaseInfo, ChatTemplateContext,
  ModelGroup, TrackedBackend, TrackedBackendRelease, ThemePref,
  CpuInfo, SpeculationMode, KvCacheCheckpointSettings, RedundantCheckpoint, CheckpointMode, StrataSettings, EngineInstallMode, EngineAdoption, AppUpdateView, BenchmarkRunResult
} from '../../shared/types'
import type { EngineCleanupSettings } from '../../shared/engineCleanup'
import type { EngineId } from '../../shared/engines'
import type { EngineCardInfo } from '../../shared/engineCard'
import type { HarnessSettings, HarnessState } from '../../shared/harnesses'

interface ModelDownloadInfo {
  id: string
  url: string
  filename: string
  destPath: string
  receivedBytes: number
  totalBytes: number
  phase: 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'cancelled'
  percent: number
  speed?: number
  repoId?: string
  error?: string
  queuePosition?: number
}
interface HfModelResult {
  id: string; author: string; name: string
  downloads: number; likes: number; tags: string[]; lastModified: string
}
interface HfFileResult { name: string; size: number; downloadUrl: string }

interface LlamaCppApi {
  // Models
  listModels: () => Promise<ModelGroup[]>
  deleteModel: (filePath: string, onlyThisFile?: boolean) => Promise<{ success: boolean; error?: string }>
  renameModel: (oldPath: string, newName: string) => Promise<{ success: boolean; newPath?: string; error?: string }>
  startModelDownload: (opts: { url: string; filename: string; repoId?: string; modelFolder?: string }) => Promise<{ success: boolean; id?: string; error?: string }>
  pauseModelDownload: (id: string) => Promise<{ success: boolean; error?: string }>
  resumeModelDownload: (id: string) => Promise<{ success: boolean; error?: string }>
  cancelModelDownload: (id: string) => Promise<{ success: boolean; error?: string }>
  listModelDownloads: () => Promise<ModelDownloadInfo[]>
  onModelDownloadProgress: (cb: (data: ModelDownloadInfo) => void) => void
  removeModelDownloadListener: () => void

  // Model folders
  listExternalModelFolders: () => Promise<string[]>
  addExternalModelFolder: () => Promise<{ success: boolean; folders?: string[]; mainFolder?: string | null }>
  removeExternalModelFolder: (folder: string) => Promise<{ success: boolean; folders: string[] }>
  getMainModelFolder: () => Promise<{ folder: string; isDefault: boolean }>
  setMainModelFolder: (folder: string) => Promise<{ success: boolean; mainModelFolder: string | null }>
  migrateModelFolders: (rootFolder: string) => Promise<{ success: boolean; migrated?: string[]; failed?: string[]; error?: string }>

  // Backends
  listBackends: () => Promise<BackendVersion[]>
  getAppUpdate: () => Promise<AppUpdateView>
  checkAppUpdate: () => Promise<AppUpdateView>
  buildAppUpdate: () => Promise<{ success: boolean; error?: string }>
  cancelAppUpdate: () => Promise<{ success: boolean }>
  setAppUpdateAuto: (on: boolean) => Promise<AppUpdateView>
  installAppUpdate: () => Promise<{ success: boolean; error?: string; manual?: boolean }>
  onAppUpdateChanged: (cb: (view: AppUpdateView) => void) => () => void
  getEngineAdoption: () => Promise<EngineAdoption>
  scanEngines: () => Promise<EngineAdoption>
  deleteBackend: (backendId: string) => Promise<{ success: boolean; error?: string }>
  deleteBackendType: (backendKey: string, backendType: string, platform?: string) => Promise<{ success: boolean; deleted?: boolean; error?: string }>
  getCommands: (backendKey: string, engine?: string) => Promise<CommandsSchema | null>
  getStrataCatalog: (backendKey: string) => Promise<{ families: Record<string, string[]> }>
  saveBackendCommands: (backendKey: string, schema: object) => Promise<{ success: boolean; error?: string }>

  // Backend folders
  listExternalBackendFolders: () => Promise<string[]>
  addExternalBackendFolder: () => Promise<{ success: boolean; folders?: string[]; mainFolder?: string | null }>
  removeExternalBackendFolder: (folder: string) => Promise<{ success: boolean; folders: string[] }>
  getMainBackendFolder: () => Promise<{ folder: string; isDefault: boolean }>
  setMainBackendFolder: (folder: string) => Promise<{ success: boolean; mainBackendFolder: string | null }>

  // Tracked backends
  listTrackedBackends: () => Promise<TrackedBackend[]>
  addTrackedBackend: (link: string, engine?: string) => Promise<{ success: boolean; error?: string; tracked?: TrackedBackend }>
  removeTrackedBackend: (trackedId: string) => Promise<{ success: boolean; error?: string }>
  checkAllBackends: () => Promise<{ results: TrackedBackendRelease[] }>
  checkTrackedBackend: (trackedId: string) => Promise<TrackedBackendRelease | { error: string }>
  getTrackerResults: () => Promise<TrackedBackendRelease[]>
  checkUpdates: () => Promise<ReleaseInfo>
  downloadRelease: (opts: { url: string; version: string; assetName: string; backendKey: string; trackedId?: string }) => Promise<{ success: boolean; path?: string; error?: string }>
  cancelBackendDownload: (trackedId?: string, assetName?: string) => Promise<{ success: boolean }>
  onDownloadProgress: (callback: (data: { percent: number; phase: string; trackedId?: string | null; assetName?: string; queuePosition?: number }) => void) => void
  removeDownloadListener: () => void

  // Templates
  listTemplates: () => Promise<Template[]>
  reorderTemplates: (orderedIds: string[]) => Promise<{ success: boolean }>
  listTemplateFolders: () => Promise<TemplateFolder[]>
  saveTemplateFolders: (folders: TemplateFolder[]) => Promise<{ success: boolean }>
  moveTemplates: (ids: string[], folderId: string | null) => Promise<{ success: boolean }>
  getLaunchCommand: (id: string) => Promise<{ command?: string; error?: string }>
  saveTemplate: (template: object, opts?: { silentSync?: boolean }) => Promise<{ success: boolean; id: string }>
  deleteTemplate: (id: string) => Promise<{ success: boolean }>
  importTemplate: () => Promise<Template | null>
  exportTemplate: (template: object) => Promise<{ success: boolean }>
  getEngineFacts: (engineId: string, backendPath: string, exe: string) => Promise<{ architectures: string[] | null }>
  saveBenchmarkMarkdown: (markdown: string, fileName: string) => Promise<{ success: boolean; cancelled?: boolean; error?: string; path?: string; copied?: boolean; copyError?: string }>

  // File pickers
  pickModelFile: () => Promise<{ name: string; path: string } | null>
  pickAnyFile: () => Promise<string | null>
  pickFolder: () => Promise<string | null>
  listLlamaDevices: (backendPath: string, exe: string) => Promise<{ name: string; description: string }[]>
  readTextFile: (filePath: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>

  // Run model
  runModel: (opts: { id: string; name: string; backendPath: string; exe: string; args: string[]; openBrowser: boolean; port: number; ignoreBaseUrlOverride?: boolean; skipCheckpoint?: boolean; checkpointMode?: CheckpointMode; engine?: EngineId; modelPath?: string; cardArgs?: Record<string, unknown> }) => Promise<{ success: boolean; pid?: number; error?: string; port?: number }>
  stopModel: (id: string, opts?: { skipCheckpoint?: boolean }) => Promise<{ success: boolean; error?: string; alreadyStopped?: boolean }>
  getRunningTemplates: () => Promise<{ id: string; pid: number; port: number; ready: boolean }[]>
  onModelError: (cb: (data: { id: string; error: string }) => void) => void
  onModelExited: (cb: (data: { id: string }) => void) => void
  onModelStarted: (cb: (data: { id: string; pid?: number; port: number }) => void) => void
  onModelReady: (cb: (data: { id: string }) => void) => void
  onTemplatesChanged: (cb: () => void) => void
  getEngineCards: () => Promise<EngineCardInfo[]>
  refreshEngineCards: () => Promise<void>
  openEngineCardsFolder: () => Promise<string>
  openEngineFolder: (cardId: string) => Promise<string>
  getSkillState: () => Promise<{ installed: boolean; dir: string; script: string }>
  checkForkCard: (cardId: string) => Promise<{ checked: number; missing: string[]; build?: string; error?: string }>
  onEngineCardsChanged: (cb: () => void) => void

  // HuggingFace
  hfSearch: (query: string, sort?: string, direction?: number) => Promise<HfModelResult[] | { error: string }>
  hfGetFiles: (repoId: string) => Promise<HfFileResult[] | { error: string }>
  hfOpenModelsDir: () => Promise<void>

  // Folders / paths
  openFolder: (path: string) => Promise<void>
  getPaths: () => Promise<{ models: string; templates: string; backend: string; mainModelFolder: string; mainBackendFolder: string }>
  openExternal: (url: string) => Promise<void>

  // Chat windows
  openChatWindow: (port: number, name: string, ctxSize?: number, template?: ChatTemplateContext) => Promise<void>
  openDetachedChatWindow: (port: number, name: string, template?: ChatTemplateContext) => Promise<void>
  resetChatOrigin: (url: string) => Promise<{ success: boolean; error?: string }>
  onAddChatTab: (cb: (data: { url: string; name: string; ctxSize?: number; template?: ChatTemplateContext }) => void) => void
  notifyTabMoved: (url: string) => Promise<void>
  onTabMovedElsewhere: (cb: (data: { url: string }) => void) => void

  getVersion: () => Promise<string>

  // Theme
  getGithubTokenStatus: () => Promise<{ hasToken: boolean; encrypted: boolean }>
  setGithubToken: (token: string) => Promise<{ success: boolean; error?: string; encrypted?: boolean; limit?: number }>
  clearGithubToken: () => Promise<{ success: boolean }>
  getTheme: () => Promise<ThemePref>
  setTheme: (theme: ThemePref) => Promise<{ success: boolean; theme: ThemePref }>
  getSystemTheme: () => Promise<'dark' | 'light'>
  onThemeChanged: (cb: (theme: ThemePref) => void) => void
  removeThemeListener: () => void

  // CPU + speculation detection
  getCpuInfo: () => Promise<CpuInfo>
  detectSpeculation: (modelPath: string, hasNativeMtp?: boolean) => Promise<import('../../../shared/types').SpecDetectionResult>

  // GGUF metadata + VRAM + system RAM
  getGgufMetadata: (modelPath: string) => Promise<any>
  getWebUi: () => Promise<import('../../shared/webui').WebUiStatus>
  setWebUi: (next: { enabled: boolean; port: number }) => Promise<import('../../shared/webui').WebUiStatus>
  forgetWebUiDevices: () => Promise<import('../../shared/webui').WebUiStatus>
  reextractModelMetadata: (modelPath: string) => Promise<{ success: boolean; meta?: any; error?: string }>
  describeModelFolder: (folderPath: string) => Promise<{ success: boolean; files?: number; folders?: number; bytes?: number; error?: string }>
  deleteModelFolder: (folderPath: string) => Promise<{ success: boolean; error?: string }>
  // Metadata cache
  getMetadataCache: () => Promise<Record<string, any>>
  clearMetadataCache: () => Promise<{ success: boolean; cleared: number }>
  // Monitoring tab.
  perfGetActiveSessions: () => Promise<{ sessionId: string; templateId: string; templateName: string; startedAt: number }[]>
  perfGetActiveSessionData: (templateId: string) => Promise<any>
  perfGetSessionHistory: () => Promise<any[]>
  perfGetSessionData: (sessionId: string) => Promise<any>
  perfSetMaxSessions: (n: number) => Promise<{ success: boolean }>
  perfExportSession: (sessionId: string) => Promise<{ success: boolean; path?: string; error?: string; canceled?: boolean }>
  perfExportAllActive: () => Promise<{ success: boolean; path?: string; error?: string; canceled?: boolean }>
  perfImportSession: () => Promise<{ success: boolean; imported?: number; error?: string; canceled?: boolean }>
  onPerfDataPoint: (cb: (data: { templateId: string; type: 'gen' | 'prefill'; point: any }) => void) => void
  onPerfRequest: (cb: (data: { templateId: string; sessionId: string; request: import('../../shared/requestMeter').PerfRequest }) => void) => void
  onPerfSessionStarted: (cb: (data: { templateId: string; sessionId: string; startedAt: number }) => void) => void
  onPerfSessionEnded: (cb: (data: { templateId: string; sessionId: string }) => void) => void
  onMetadataExtracting: (cb: (data: { modelPath: string; name: string; status: 'extracting' | 'done' | 'error' }) => void) => void
  removeMetadataExtractingListener: () => void
  onGgufMetadataUpdated: (cb: (data: { modelPath: string; meta: any }) => void) => void
  removeGgufMetadataUpdatedListener: () => void
  getVramInfo: () => Promise<any>
  getSystemRam: () => Promise<{ totalRAMMB: number; freeRAMMB: number }>

  // Model defaults + guardrails
  getModelDefaults: () => Promise<any>
  setModelDefaults: (defaults: any) => Promise<{ success: boolean }>

  // Base URL override
  getBaseUrlOverride: () => Promise<any>
  setBaseUrlOverride: (opts: any) => Promise<{ success: boolean }>
  getReverseProxy: () => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  setReverseProxy: (enabled: boolean) => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  setSoleRun: (enabled: boolean) => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  releaseQueueWait: () => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  setQueueTimeout: (minutes: number) => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  skipQueueTurn: () => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  setIdleUnload: (minutes: number) => Promise<import('../../shared/reverseProxy').ReverseProxyStatus>
  getAgentBoard: () => Promise<import('../../shared/agentMessages').AgentBoardEntry[]>
  getAgentMessageText: (id: string, to: string | null) => Promise<string>
  getAgentMessaging: () => Promise<import('../../shared/agentMessages').AgentMessagingStatus>
  saveAgentMessaging: (settings: import('../../shared/agentMessages').AgentMessagingSettings) => Promise<import('../../shared/agentMessages').AgentMessagingStatus>
  removeAgent: (key: string) => Promise<import('../../shared/agentMessages').AgentMessagingStatus>
  onProxyNotice: (cb: (data: { message: string }) => void) => void
  getLaunchSettings: () => Promise<{ launchOnStartup: boolean; autostartMainTemplates: boolean; keepOpen: boolean }>
  setKeepOpen: (enabled: boolean) => Promise<{ success: boolean }>
  getDataSync: () => Promise<import('../../shared/dataSync').DataSyncStatus>
  setDataSync: (config: import('../../shared/dataSync').DataSyncConfig) => Promise<{ success: boolean; error?: string }>
  reorderTrackedBackends: (orderedIds: string[]) => Promise<{ success: boolean }>
  getHarnessOrder: () => Promise<string[]>
  setHarnessOrder: (order: string[]) => Promise<{ success: boolean }>
  setLaunchOnStartup: (enabled: boolean) => Promise<{ success: boolean }>
  setAutostartMainTemplates: (enabled: boolean) => Promise<{ success: boolean }>
  updateTrackedEngines: () => Promise<{ updated: string[]; errors: string[] }>
  installGitEngine: (trackedId: string) => Promise<{ success: boolean; error?: string; path?: string }>
  updateGitEngine: (trackedId: string, opts?: { pull?: boolean }) => Promise<{ success: boolean; error?: string; updated?: boolean; skipped?: string }>
  getEngineSettings: () => Promise<{ autoUpdateTrackedEngines: boolean; engineCleanup: EngineCleanupSettings; engineInstallModes: Record<string, EngineInstallMode>; autoUpdateBuildTools: boolean; buildToolsOnPath: boolean; rocmChannel: 'stable' | 'nightly'; rocmSource: 'tarball' | 'pip'; strata: StrataSettings; strataDataDir: string; strataRememberedDataDir: string | null; gitAvailable: boolean }>
  runBenchmark: (templateId: string, opts?: { prompts?: string[]; promptTokens?: number }) => Promise<BenchmarkRunResult>
  cancelBenchmark: () => Promise<{ success: boolean }>
  setEngineTracked: (buildId: string, tracked: boolean) => Promise<{ success: boolean; error?: string; notice?: string; deleted?: boolean }>
  setEngineCleanup: (patch: Partial<EngineCleanupSettings>) => Promise<{ success: boolean; settings: EngineCleanupSettings; deleted: string[] }>
  setAutoUpdateTrackedEngines: (enabled: boolean) => Promise<{ success: boolean }>
  setEngineInstallMode: (trackedId: string, mode: EngineInstallMode) => Promise<{ success: boolean }>
  buildFromSource: (opts: { trackedId: string; type: string; extraArgs?: string; installTools?: boolean; gpuTarget?: string; pull?: boolean }) => Promise<{ success: boolean; path?: string; error?: string }>
  cancelSourceBuild: (trackedId: string, type: string) => Promise<{ success: boolean }>
  getBuildToolsPlan: (type: string, gpuTarget?: string) => Promise<{ manager: string | null; tools: { id: string; label: string; present: boolean; installable: boolean; reason?: string; outdated: boolean; detail?: string; needsGpu?: boolean }[] } | null>
  getGpuScores: () => Promise<{ cuda: number; rocm: number }>
  getRocmGpus: () => Promise<{ detected: { name: string; gfx: string | null }[]; gpus: { gfx: string; label: string; family: string }[] }>
  setRocmChannel: (channel: 'stable' | 'nightly') => Promise<{ success: boolean }>
  setRocmSource: (source: 'tarball' | 'pip') => Promise<{ success: boolean }>
  installBuildTools: (opts: { type: string; mode: 'install' | 'update'; gpuTarget?: string }) => Promise<{ success: boolean; error?: string }>
  setAutoUpdateBuildTools: (enabled: boolean) => Promise<{ success: boolean }>
  setBuildToolsOnPath: (enabled: boolean) => Promise<{ success: boolean; error?: string }>
  onEngineUpdateState: (cb: (data: { trackedId: string; busy: boolean }) => void) => void
  setStrataSettings: (patch: { pullBeforeLaunch?: boolean; parallelOverride?: number | null; data?: Partial<StrataSettings['data']> }) => Promise<{ success: boolean }>
  pickStrataDataFolder: () => Promise<string | null>
  getGlobalEngineBackends: () => Promise<Partial<Record<EngineId, { backendKey: string }>>>
  setGlobalEngineBackend: (engine: string, backendKey: string | null) => Promise<{ success: boolean; error?: string }>
  getGlobalBackend: () => Promise<{ backendKey: string; backendVersion: string; backendType?: string | null } | null>
  setGlobalBackend: (backend: { backendKey: string; backendVersion: string; backendType?: string | null } | null) => Promise<{ success: boolean }>
  getMcpSettings: () => Promise<any>
  setMcpSettings: (mcp: any) => Promise<{ success: boolean }>
  addSkillFiles: () => Promise<{ success: boolean; error?: string }>
  removeSkillFiles: () => Promise<{ success: boolean }>

  // KV Cache Checkpoints
  installCardEngine: (cardId: string) => Promise<{ success: boolean; path?: string; error?: string }>
  cancelCardInstall: (key: string) => Promise<{ success: boolean }>
  getEngineOverrides: () => Promise<Record<string, Record<string, unknown>>>
  setEngineOverrides: (engine: string, values: Record<string, unknown>) => Promise<{ success: boolean }>
  onEngineOverridesChanged: (cb: (all: Record<string, Record<string, unknown>>) => void) => () => void
  radianceModel: (modelPath: string) => Promise<{ model?: import('../../shared/radianceMemory').RadianceModel; pinLimitMB?: number | null; error?: string }>
  cardAutoArgs: (engine: string, opts: { modelPath: string; templateName: string; checkpointMode?: string; args: Record<string, unknown> }) => Promise<Record<string, unknown>>
  getKvCacheCheckpoints: () => Promise<KvCacheCheckpointSettings>
  setKvCacheCheckpoints: (opts: Partial<KvCacheCheckpointSettings>) => Promise<{ success: boolean }>
  listExternalCheckpointFolders: () => Promise<string[]>
  addExternalCheckpointFolder: () => Promise<{ success: boolean; folders?: string[]; mainFolder?: string | null }>
  removeExternalCheckpointFolder: (folder: string) => Promise<{ success: boolean; folders: string[] }>
  getMainCheckpointFolder: () => Promise<{ folder: string; isDefault: boolean }>
  setMainCheckpointFolder: (folder: string) => Promise<{ success: boolean; mainFolder: string | null }>
  scanRedundantCheckpoints: () => Promise<RedundantCheckpoint[]>
  deleteRedundantCheckpoints: (files: string[]) => Promise<{ success: boolean; deleted: number }>

  // Sampling presets
  listSamplingPresets: () => Promise<any[]>
  addSamplingPreset: (name: string, values: any) => Promise<any>
  deleteSamplingPreset: (id: string) => Promise<{ success: boolean }>
  starSamplingPreset: (id: string) => Promise<{ success: boolean }>

  // Harness Manager
  getHarnessState: () => Promise<HarnessState>
  setHarnessSettings: (patch: Partial<HarnessSettings>) => Promise<{ success: boolean }>
  syncHarnessesNow: () => Promise<HarnessState>
  checkHarnessUpdates: () => Promise<HarnessState>
  installHarness: (id: string) => Promise<{ success: boolean; error?: string }>
  rebuildHarness: (id: string) => Promise<{ success: boolean; error?: string }>
  removeHarness: (id: string) => Promise<{ success: boolean; error?: string }>
  updateHarness: (id: string) => Promise<{ success: boolean; error?: string }>
  updateAllHarnesses: () => Promise<HarnessState>
  openHarnessConfig: (id: string) => Promise<void>
  onHarnessesChanged: (cb: () => void) => void
  removeHarnessesChangedListener: () => void

  // Silent backend check
  onBackendsCheckedSilent: (cb: (data: any) => void) => void

  // Backends list changed (e.g. after auto-cleanup of outdated versions)
  onBackendsChanged: (cb: (data: { deleted: string[] }) => void) => void
  removeBackendsChangedListener: () => void

  // Server log stream
  onServerLog: (cb: (data: { id: string; name: string; stream: string; line: string; ts: number }) => void) => void
  removeServerLogListener: () => void
  clearLogs: () => Promise<void>
}
declare global {
  interface Window { api: LlamaCppApi }
}
