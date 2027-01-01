import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  ModelGroup, BackendVersion, TrackedBackend, ChatTemplateContext,
  TrackedBackendRelease, ThemePref, ReleaseInfo, CpuInfo, SpecDetectionResult, StrataSettings, EngineInstallMode, EngineAdoption, AppUpdateView, BenchmarkRunResult
} from '../shared/types'
import type { EngineCleanupSettings } from '../shared/engineCleanup'
import type { EngineId } from '../shared/engines'
import type { EngineCardInfo } from '../shared/engineCard'
import type { DataSyncConfig, DataSyncStatus } from '../shared/dataSync'
import { syncUiPrefs } from './uiPrefs'
import type { WebUiStatus } from '../shared/webui'
import type { HarnessSettings, HarnessState } from '../shared/harnesses'

try { syncUiPrefs(window.localStorage) } catch (err) { console.error('[data-sync] preferences:', err) }

const api = {
  setKeepOpen: (enabled: boolean) => ipcRenderer.invoke('set-keep-open', enabled) as Promise<{ success: boolean }>,
  getDataSync: () => ipcRenderer.invoke('get-data-sync') as Promise<DataSyncStatus>,
  setDataSync: (config: DataSyncConfig) => ipcRenderer.invoke('set-data-sync', config) as Promise<{ success: boolean; error?: string }>,
  reorderTrackedBackends: (orderedIds: string[]) => ipcRenderer.invoke('reorder-tracked-backends', orderedIds) as Promise<{ success: boolean }>,
  getHarnessOrder: () => ipcRenderer.invoke('get-harness-order') as Promise<string[]>,
  setHarnessOrder: (order: string[]) => ipcRenderer.invoke('set-harness-order', order) as Promise<{ success: boolean }>,
  // ----- Models -----
  listModels: () => ipcRenderer.invoke('list-models') as Promise<ModelGroup[]>,
  deleteModel: (filePath: string, onlyThisFile?: boolean) => ipcRenderer.invoke('delete-model', filePath, onlyThisFile),
  renameModel: (oldPath: string, newName: string) => ipcRenderer.invoke('rename-model', oldPath, newName),
  startModelDownload: (opts: object) => ipcRenderer.invoke('start-model-download', opts),
  pauseModelDownload: (id: string) => ipcRenderer.invoke('pause-model-download', id),
  resumeModelDownload: (id: string) => ipcRenderer.invoke('resume-model-download', id),
  cancelModelDownload: (id: string) => ipcRenderer.invoke('cancel-model-download', id),
  listModelDownloads: () => ipcRenderer.invoke('list-model-downloads'),
  onModelDownloadProgress: (cb: (data: object) => void) => {
    ipcRenderer.removeAllListeners('model-download-progress')
    ipcRenderer.on('model-download-progress', (_e, data) => cb(data))
  },
  removeModelDownloadListener: () => ipcRenderer.removeAllListeners('model-download-progress'),

  // ----- Model folders (external + main/starred) -----
  listExternalModelFolders: () => ipcRenderer.invoke('list-external-model-folders') as Promise<string[]>,
  addExternalModelFolder: () => ipcRenderer.invoke('add-external-model-folder'),
  removeExternalModelFolder: (folder: string) => ipcRenderer.invoke('remove-external-model-folder', folder),
  getMainModelFolder: () => ipcRenderer.invoke('get-main-model-folder') as Promise<{ folder: string; isDefault: boolean }>,
  setMainModelFolder: (folder: string) => ipcRenderer.invoke('set-main-model-folder', folder),
  migrateModelFolders: (rootFolder: string) => ipcRenderer.invoke('migrate-model-folders', rootFolder),

  // ----- Backends -----
  listBackends: () => ipcRenderer.invoke('list-backends') as Promise<BackendVersion[]>,
  getAppUpdate: () => ipcRenderer.invoke('get-app-update') as Promise<AppUpdateView>,
  checkAppUpdate: () => ipcRenderer.invoke('check-app-update') as Promise<AppUpdateView>,
  buildAppUpdate: () => ipcRenderer.invoke('build-app-update') as Promise<{ success: boolean; error?: string }>,
  cancelAppUpdate: () => ipcRenderer.invoke('cancel-app-update') as Promise<{ success: boolean }>,
  setAppUpdateAuto: (on: boolean) => ipcRenderer.invoke('set-app-update-auto', on) as Promise<AppUpdateView>,
  installAppUpdate: () => ipcRenderer.invoke('install-app-update') as Promise<{ success: boolean; error?: string; manual?: boolean }>,
  onAppUpdateChanged: (cb: (view: AppUpdateView) => void) => {
    const handler = (_e: unknown, view: AppUpdateView) => cb(view)
    ipcRenderer.on('app-update-changed', handler)
    return () => ipcRenderer.removeListener('app-update-changed', handler)
  },
  getEngineAdoption: () => ipcRenderer.invoke('get-engine-adoption') as Promise<EngineAdoption>,
  scanEngines: () => ipcRenderer.invoke('scan-engines') as Promise<EngineAdoption>,
  deleteBackend: (backendId: string) => ipcRenderer.invoke('delete-backend', backendId),
  deleteBackendType: (backendKey: string, backendType: string, platform?: string) => ipcRenderer.invoke('delete-backend-type', { backendKey, backendType, platform }) as Promise<{ success: boolean; deleted?: boolean; error?: string }>,
  getCommands: (backendKey: string, engine?: string) => ipcRenderer.invoke('get-commands', backendKey, engine),
  getStrataCatalog: (backendKey: string) => ipcRenderer.invoke('get-strata-catalog', backendKey),
  saveBackendCommands: (backendKey: string, schema: object) => ipcRenderer.invoke('save-backend-commands', backendKey, schema),

  // ----- Backend folders (external + main/starred) -----
  listExternalBackendFolders: () => ipcRenderer.invoke('list-external-backend-folders') as Promise<string[]>,
  addExternalBackendFolder: () => ipcRenderer.invoke('add-external-backend-folder'),
  removeExternalBackendFolder: (folder: string) => ipcRenderer.invoke('remove-external-backend-folder', folder),
  getMainBackendFolder: () => ipcRenderer.invoke('get-main-backend-folder') as Promise<{ folder: string; isDefault: boolean }>,
  setMainBackendFolder: (folder: string) => ipcRenderer.invoke('set-main-backend-folder', folder),

  // ----- Tracked backends (Backends Tracker) -----
  listTrackedBackends: () => ipcRenderer.invoke('list-tracked-backends') as Promise<TrackedBackend[]>,
  addTrackedBackend: (link: string, engine?: string) => ipcRenderer.invoke('add-tracked-backend', link, engine) as Promise<{ success: boolean; error?: string; tracked?: TrackedBackend }>,
  removeTrackedBackend: (trackedId: string) => ipcRenderer.invoke('remove-tracked-backend', trackedId),
  checkAllBackends: () => ipcRenderer.invoke('check-all-backends') as Promise<{ results: TrackedBackendRelease[] }>,
  checkTrackedBackend: (trackedId: string) => ipcRenderer.invoke('check-tracked-backend', trackedId) as Promise<TrackedBackendRelease | { error: string }>,
  getTrackerResults: () => ipcRenderer.invoke('tracker-results') as Promise<TrackedBackendRelease[]>,
  // Legacy single check (for UpdateBanner / Titlebar) — returns llama.cpp release.
  checkUpdates: () => ipcRenderer.invoke('check-updates') as Promise<ReleaseInfo>,
  downloadRelease: (opts: object) => ipcRenderer.invoke('download-release', opts),
  cancelBackendDownload: (trackedId?: string, assetName?: string) => ipcRenderer.invoke('cancel-backend-download', trackedId, assetName),
  onDownloadProgress: (callback: (data: { percent: number; phase: string; trackedId?: string | null; assetName?: string; queuePosition?: number }) => void) => {
    ipcRenderer.removeAllListeners('download-progress')
    ipcRenderer.on('download-progress', (_event, data) => callback(data))
  },
  removeDownloadListener: () => ipcRenderer.removeAllListeners('download-progress'),

  // ----- Templates -----
  listTemplates: () => ipcRenderer.invoke('list-templates'),
  reorderTemplates: (orderedIds: string[]) => ipcRenderer.invoke('reorder-templates', orderedIds),
  listTemplateFolders: () => ipcRenderer.invoke('list-template-folders'),
  saveTemplateFolders: (folders: unknown[]) => ipcRenderer.invoke('save-template-folders', folders),
  moveTemplates: (ids: string[], folderId: string | null) => ipcRenderer.invoke('move-templates', ids, folderId),
  getLaunchCommand: (id: string) => ipcRenderer.invoke('get-launch-command', id),
  saveTemplate: (template: object, opts?: { silentSync?: boolean }) => ipcRenderer.invoke('save-template', template, opts),
  deleteTemplate: (id: string) => ipcRenderer.invoke('delete-template', id),
  importTemplate: () => ipcRenderer.invoke('import-template'),
  exportTemplate: (template: object) => ipcRenderer.invoke('export-template', template),
  getEngineFacts: (engineId: string, backendPath: string, exe: string) => ipcRenderer.invoke('get-engine-facts', engineId, backendPath, exe),
  saveBenchmarkMarkdown: (markdown: string, fileName: string) => ipcRenderer.invoke('save-benchmark-markdown', markdown, fileName),

  // ----- File pickers -----
  pickModelFile: () => ipcRenderer.invoke('pick-model-file'),
  pickAnyFile: () => ipcRenderer.invoke('pick-any-file'),
  pickFolder: () => ipcRenderer.invoke('pick-folder') as Promise<string | null>,
  listLlamaDevices: (backendPath: string, exe: string) => ipcRenderer.invoke('list-llama-devices', backendPath, exe),
  readTextFile: (filePath: string) => ipcRenderer.invoke('read-text-file', filePath),

  // ----- Run model -----
  runModel: (opts: object) => ipcRenderer.invoke('run-model', opts),
  stopModel: (id: string, opts?: { skipCheckpoint?: boolean }) => ipcRenderer.invoke('stop-model', id, opts),
  getRunningTemplates: () => ipcRenderer.invoke('get-running-templates') as Promise<{ id: string; pid: number; port: number; ready: boolean }[]>,
  onModelError: (cb: (data: { id: string; error: string }) => void) => {
    ipcRenderer.removeAllListeners('model-error')
    ipcRenderer.on('model-error', (_e, data) => cb(data))
  },
  onModelExited: (cb: (data: { id: string }) => void) => {
    ipcRenderer.removeAllListeners('model-exited')
    ipcRenderer.on('model-exited', (_e, data) => cb(data))
  },
  onModelStarted: (cb: (data: { id: string; pid?: number; port: number }) => void) => {
    ipcRenderer.removeAllListeners('model-started')
    ipcRenderer.on('model-started', (_e, data) => cb(data))
  },
  onModelReady: (cb: (data: { id: string }) => void) => {
    ipcRenderer.removeAllListeners('model-ready')
    ipcRenderer.on('model-ready', (_e, data) => cb(data))
  },
  onTemplatesChanged: (cb: () => void) => {
    ipcRenderer.removeAllListeners('templates-changed')
    ipcRenderer.on('templates-changed', () => cb())
  },

  // ----- Engine cards -----
  getEngineCards: () => ipcRenderer.invoke('get-engine-cards') as Promise<EngineCardInfo[]>,
  refreshEngineCards: () => ipcRenderer.invoke('refresh-engine-cards') as Promise<void>,
  openEngineCardsFolder: () => ipcRenderer.invoke('open-engine-cards-folder') as Promise<string>,
  openEngineFolder: (cardId: string) => ipcRenderer.invoke('open-engine-folder', cardId) as Promise<string>,
  getSkillState: () => ipcRenderer.invoke('get-skill-state') as Promise<{ installed: boolean; dir: string; script: string }>,
  checkForkCard: (cardId: string) => ipcRenderer.invoke('check-fork-card', cardId) as Promise<{ checked: number; missing: string[]; build?: string; error?: string }>,
  onEngineCardsChanged: (cb: () => void) => {
    ipcRenderer.removeAllListeners('engine-cards-changed')
    ipcRenderer.on('engine-cards-changed', () => cb())
  },

  // ----- HuggingFace -----
  hfSearch: (query: string, sort?: string, direction?: number) => ipcRenderer.invoke('hf-search', query, sort, direction),
  hfGetFiles: (repoId: string) => ipcRenderer.invoke('hf-get-files', repoId),
  hfOpenModelsDir: () => ipcRenderer.invoke('hf-open-models-dir'),

  // ----- Folders / paths -----
  openFolder: (path: string) => ipcRenderer.invoke('open-folder', path),
  getPaths: () => ipcRenderer.invoke('get-paths') as Promise<{ models: string; templates: string; backend: string; mainModelFolder: string; mainBackendFolder: string }>,
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),

  // ----- Chat windows -----
  openChatWindow: (port: number, name: string, ctxSize?: number, template?: ChatTemplateContext) => ipcRenderer.invoke('open-chat-window', port, name, ctxSize, template),
  openDetachedChatWindow: (port: number, name: string, template?: ChatTemplateContext) => ipcRenderer.invoke('open-detached-chat-window', port, name, template),
  resetChatOrigin: (url: string) => ipcRenderer.invoke('reset-chat-origin', url),
  onAddChatTab: (cb: (data: { url: string; name: string; ctxSize?: number; template?: ChatTemplateContext }) => void) => {
    ipcRenderer.removeAllListeners('add-chat-tab')
    ipcRenderer.on('add-chat-tab', (_e, data) => cb(data))
  },
  notifyTabMoved: (url: string) => ipcRenderer.invoke('notify-tab-moved', url),
  onTabMovedElsewhere: (cb: (data: { url: string }) => void) => {
    ipcRenderer.removeAllListeners('tab-moved-elsewhere')
    ipcRenderer.on('tab-moved-elsewhere', (_e, data) => cb(data))
  },

  getVersion: () => ipcRenderer.invoke('get-version'),

  // ----- Theme -----
  getGithubTokenStatus: () => ipcRenderer.invoke('github-token-status') as Promise<{ hasToken: boolean; encrypted: boolean }>,
  setGithubToken: (token: string) => ipcRenderer.invoke('github-token-set', token) as Promise<{ success: boolean; error?: string; encrypted?: boolean; limit?: number }>,
  clearGithubToken: () => ipcRenderer.invoke('github-token-clear') as Promise<{ success: boolean }>,
  getTheme: () => ipcRenderer.invoke('get-theme') as Promise<ThemePref>,
  setTheme: (theme: ThemePref) => ipcRenderer.invoke('set-theme', theme) as Promise<{ success: boolean; theme: ThemePref }>,
  getSystemTheme: () => ipcRenderer.invoke('get-system-theme') as Promise<'dark' | 'light'>,
  onThemeChanged: (cb: (theme: ThemePref) => void) => {
    ipcRenderer.removeAllListeners('theme-changed')
    ipcRenderer.on('theme-changed', (_e, theme: ThemePref) => cb(theme))
  },
  removeThemeListener: () => ipcRenderer.removeAllListeners('theme-changed'),

  // ----- CPU info (for thread slider bounds) -----
  getCpuInfo: () => ipcRenderer.invoke('get-cpu-info') as Promise<CpuInfo>,

  // ----- GGUF speculation auto-detection -----
  detectSpeculation: (modelPath: string, hasNativeMtp?: boolean) => ipcRenderer.invoke('detect-speculation', modelPath, hasNativeMtp) as Promise<SpecDetectionResult>,

  // ----- GGUF metadata parser (features 12/13/14/16/29) -----
  getWebUi: () => ipcRenderer.invoke('webui-get') as Promise<WebUiStatus>,
  setWebUi: (next: { enabled: boolean; port: number }) => ipcRenderer.invoke('webui-set', next) as Promise<WebUiStatus>,
  forgetWebUiDevices: () => ipcRenderer.invoke('webui-forget-devices') as Promise<WebUiStatus>,
  getGgufMetadata: (modelPath: string) => ipcRenderer.invoke('get-gguf-metadata', modelPath) as Promise<any>,
  reextractModelMetadata: (modelPath: string) => ipcRenderer.invoke('reextract-model-metadata', modelPath) as Promise<{ success: boolean; meta?: any; error?: string }>,
  describeModelFolder: (folderPath: string) => ipcRenderer.invoke('describe-model-folder', folderPath) as Promise<{ success: boolean; files?: number; folders?: number; bytes?: number; error?: string }>,
  deleteModelFolder: (folderPath: string) => ipcRenderer.invoke('delete-model-folder', folderPath) as Promise<{ success: boolean; error?: string }>,
  // Metadata cache (bulk-load + live updates)
  getMetadataCache: () => ipcRenderer.invoke('get-metadata-cache') as Promise<Record<string, any>>,
  clearMetadataCache: () => ipcRenderer.invoke('clear-metadata-cache') as Promise<{ success: boolean; cleared: number }>,
  // Monitoring tab.
  perfGetActiveSessions: () => ipcRenderer.invoke('perf-get-active-sessions') as Promise<{ sessionId: string; templateId: string; templateName: string; startedAt: number }[]>,
  perfGetActiveSessionData: (templateId: string) => ipcRenderer.invoke('perf-get-active-session-data', templateId) as Promise<any>,
  perfGetSessionHistory: () => ipcRenderer.invoke('perf-get-session-history') as Promise<any[]>,
  perfGetSessionData: (sessionId: string) => ipcRenderer.invoke('perf-get-session-data', sessionId) as Promise<any>,
  perfSetMaxSessions: (n: number) => ipcRenderer.invoke('perf-set-max-sessions', n) as Promise<{ success: boolean }>,
  perfExportSession: (sessionId: string) => ipcRenderer.invoke('perf-export-session', sessionId) as Promise<{ success: boolean; path?: string; error?: string; canceled?: boolean }>,
  perfExportAllActive: () => ipcRenderer.invoke('perf-export-all-active') as Promise<{ success: boolean; path?: string; error?: string; canceled?: boolean }>,
  perfImportSession: () => ipcRenderer.invoke('perf-import-session') as Promise<{ success: boolean; imported?: number; error?: string; canceled?: boolean }>,
  onPerfDataPoint: (cb: (data: { templateId: string; type: 'gen' | 'prefill'; point: any }) => void) => {
    ipcRenderer.removeAllListeners('perf-data-point')
    ipcRenderer.on('perf-data-point', (_e, data) => cb(data))
  },
  onPerfRequest: (cb: (data: { templateId: string; sessionId: string; request: import('../shared/requestMeter').PerfRequest }) => void) => {
    ipcRenderer.removeAllListeners('perf-request')
    ipcRenderer.on('perf-request', (_e, data) => cb(data))
  },
  onPerfSessionStarted: (cb: (data: { templateId: string; sessionId: string; startedAt: number }) => void) => {
    ipcRenderer.removeAllListeners('perf-session-started')
    ipcRenderer.on('perf-session-started', (_e, data) => cb(data))
  },
  onPerfSessionEnded: (cb: (data: { templateId: string; sessionId: string }) => void) => {
    ipcRenderer.removeAllListeners('perf-session-ended')
    ipcRenderer.on('perf-session-ended', (_e, data) => cb(data))
  },
  onMetadataExtracting: (cb: (data: { modelPath: string; name: string; status: 'extracting' | 'done' | 'error' }) => void) => {
    ipcRenderer.removeAllListeners('metadata-extracting')
    ipcRenderer.on('metadata-extracting', (_e, data) => cb(data))
  },
  removeMetadataExtractingListener: () => ipcRenderer.removeAllListeners('metadata-extracting'),
  onGgufMetadataUpdated: (cb: (data: { modelPath: string; meta: any }) => void) => {
    ipcRenderer.removeAllListeners('gguf-metadata-updated')
    ipcRenderer.on('gguf-metadata-updated', (_e, data) => cb(data))
  },
  removeGgufMetadataUpdatedListener: () => ipcRenderer.removeAllListeners('gguf-metadata-updated'),

  // ----- VRAM + system RAM telemetry (features 14/19) -----
  getVramInfo: () => ipcRenderer.invoke('get-vram-info') as Promise<any>,
  getSystemRam: () => ipcRenderer.invoke('get-system-ram') as Promise<{ totalRAMMB: number; freeRAMMB: number }>,

  // ----- Model Defaults settings (features 18/19) -----
  getModelDefaults: () => ipcRenderer.invoke('get-model-defaults') as Promise<any>,
  setModelDefaults: (defaults: any) => ipcRenderer.invoke('set-model-defaults', defaults) as Promise<{ success: boolean }>,

  // ----- Base URL Override -----
  getBaseUrlOverride: () => ipcRenderer.invoke('get-base-url-override') as Promise<any>,
  setBaseUrlOverride: (opts: any) => ipcRenderer.invoke('set-base-url-override', opts) as Promise<{ success: boolean }>,
  // ----- Reverse proxy -----
  getReverseProxy: () => ipcRenderer.invoke('get-reverse-proxy') as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  setReverseProxy: (enabled: boolean) => ipcRenderer.invoke('set-reverse-proxy', enabled) as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  setSoleRun: (enabled: boolean) => ipcRenderer.invoke('set-sole-run', enabled) as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  releaseQueueWait: () => ipcRenderer.invoke('release-queue-wait') as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  setQueueTimeout: (minutes: number) => ipcRenderer.invoke('set-queue-timeout', minutes) as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  skipQueueTurn: () => ipcRenderer.invoke('skip-queue-turn') as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  setIdleUnload: (minutes: number) => ipcRenderer.invoke('set-idle-unload', minutes) as Promise<import('../shared/reverseProxy').ReverseProxyStatus>,
  // ----- Agent messaging -----
  getAgentMessaging: () => ipcRenderer.invoke('get-agent-messaging') as Promise<import('../shared/agentMessages').AgentMessagingStatus>,
  saveAgentMessaging: (settings: import('../shared/agentMessages').AgentMessagingSettings) => ipcRenderer.invoke('save-agent-messaging', settings) as Promise<import('../shared/agentMessages').AgentMessagingStatus>,
  getAgentBoard: () => ipcRenderer.invoke('get-agent-board') as Promise<import('../shared/agentMessages').AgentBoardEntry[]>,
  getAgentMessageText: (id: string, to: string | null) => ipcRenderer.invoke('get-agent-message-text', id, to) as Promise<string>,
  removeAgent: (key: string) => ipcRenderer.invoke('remove-agent', key) as Promise<import('../shared/agentMessages').AgentMessagingStatus>,
  onProxyNotice: (cb: (data: { message: string }) => void) => {
    ipcRenderer.removeAllListeners('proxy-notice')
    ipcRenderer.on('proxy-notice', (_e, data) => cb(data))
  },
  getLaunchSettings: () => ipcRenderer.invoke('get-launch-settings') as Promise<{ launchOnStartup: boolean; autostartMainTemplates: boolean; keepOpen: boolean }>,
  setLaunchOnStartup: (enabled: boolean) => ipcRenderer.invoke('set-launch-on-startup', enabled) as Promise<{ success: boolean }>,
  setAutostartMainTemplates: (enabled: boolean) => ipcRenderer.invoke('set-autostart-main-templates', enabled) as Promise<{ success: boolean }>,
  // ----- Engines (git-installed engines, tracker auto-update, Strata) -----
  updateTrackedEngines: () => ipcRenderer.invoke('update-tracked-engines') as Promise<{ updated: string[]; errors: string[] }>,
  installGitEngine: (trackedId: string) => ipcRenderer.invoke('install-git-engine', trackedId) as Promise<{ success: boolean; error?: string; path?: string }>,
  updateGitEngine: (trackedId: string, opts?: { pull?: boolean }) => ipcRenderer.invoke('update-git-engine', trackedId, opts) as Promise<{ success: boolean; error?: string; updated?: boolean; skipped?: string }>,
  getEngineSettings: () => ipcRenderer.invoke('get-engine-settings') as Promise<{ autoUpdateTrackedEngines: boolean; engineCleanup: EngineCleanupSettings; engineInstallModes: Record<string, EngineInstallMode>; autoUpdateBuildTools: boolean; buildToolsOnPath: boolean; rocmChannel: 'stable' | 'nightly'; rocmSource: 'tarball' | 'pip'; strata: StrataSettings; strataDataDir: string; strataRememberedDataDir: string | null; gitAvailable: boolean }>,
  runBenchmark: (templateId: string, opts?: { prompts?: string[]; promptTokens?: number }) => ipcRenderer.invoke('run-benchmark', templateId, opts) as Promise<BenchmarkRunResult>,
  cancelBenchmark: () => ipcRenderer.invoke('cancel-benchmark') as Promise<{ success: boolean }>,
  setEngineTracked: (buildId: string, tracked: boolean) => ipcRenderer.invoke('set-engine-tracked', buildId, tracked) as Promise<{ success: boolean; error?: string; notice?: string; deleted?: boolean }>,
  setEngineCleanup: (patch: Partial<EngineCleanupSettings>) => ipcRenderer.invoke('set-engine-cleanup', patch) as Promise<{ success: boolean; settings: EngineCleanupSettings; deleted: string[] }>,
  setAutoUpdateTrackedEngines: (enabled: boolean) => ipcRenderer.invoke('set-auto-update-tracked-engines', enabled) as Promise<{ success: boolean }>,
  setEngineInstallMode: (trackedId: string, mode: EngineInstallMode) => ipcRenderer.invoke('set-engine-install-mode', trackedId, mode) as Promise<{ success: boolean }>,
  buildFromSource: (opts: { trackedId: string; type: string; extraArgs?: string; installTools?: boolean; gpuTarget?: string; pull?: boolean }) => ipcRenderer.invoke('build-from-source', opts) as Promise<{ success: boolean; path?: string; error?: string }>,
  cancelSourceBuild: (trackedId: string, type: string) => ipcRenderer.invoke('cancel-source-build', trackedId, type) as Promise<{ success: boolean }>,
  getBuildToolsPlan: (type: string, gpuTarget?: string) => ipcRenderer.invoke('get-build-tools-plan', type, gpuTarget) as Promise<{ manager: string | null; tools: { id: string; label: string; present: boolean; installable: boolean; reason?: string; outdated: boolean; detail?: string; needsGpu?: boolean }[] } | null>,
  getGpuScores: () => ipcRenderer.invoke('get-gpu-scores') as Promise<{ cuda: number; rocm: number }>,
  getRocmGpus: () => ipcRenderer.invoke('get-rocm-gpus') as Promise<{ detected: { name: string; gfx: string | null }[]; gpus: { gfx: string; label: string; family: string }[] }>,
  setRocmChannel: (channel: 'stable' | 'nightly') => ipcRenderer.invoke('set-rocm-channel', channel) as Promise<{ success: boolean }>,
  setRocmSource: (source: 'tarball' | 'pip') => ipcRenderer.invoke('set-rocm-source', source) as Promise<{ success: boolean }>,
  installBuildTools: (opts: { type: string; mode: 'install' | 'update'; gpuTarget?: string }) => ipcRenderer.invoke('install-build-tools', opts) as Promise<{ success: boolean; error?: string }>,
  setAutoUpdateBuildTools: (enabled: boolean) => ipcRenderer.invoke('set-auto-update-build-tools', enabled) as Promise<{ success: boolean }>,
  setBuildToolsOnPath: (enabled: boolean) => ipcRenderer.invoke('set-build-tools-on-path', enabled) as Promise<{ success: boolean; error?: string }>,
  onEngineUpdateState: (cb: (data: { trackedId: string; busy: boolean }) => void) => {
    ipcRenderer.removeAllListeners('engine-update-state')
    ipcRenderer.on('engine-update-state', (_e, data) => cb(data))
  },
  setStrataSettings: (patch: { pullBeforeLaunch?: boolean; parallelOverride?: number | null; data?: Partial<StrataSettings['data']> }) => ipcRenderer.invoke('set-strata-settings', patch) as Promise<{ success: boolean }>,
  pickStrataDataFolder: () => ipcRenderer.invoke('pick-strata-data-folder') as Promise<string | null>,
  getGlobalEngineBackends: () => ipcRenderer.invoke('get-global-engine-backends') as Promise<Partial<Record<EngineId, { backendKey: string }>>>,
  setGlobalEngineBackend: (engine: string, backendKey: string | null) => ipcRenderer.invoke('set-global-engine-backend', engine, backendKey) as Promise<{ success: boolean; error?: string }>,
  getGlobalBackend: () => ipcRenderer.invoke('get-global-backend') as Promise<{ backendKey: string; backendVersion: string; backendType?: string | null } | null>,
  setGlobalBackend: (backend: { backendKey: string; backendVersion: string; backendType?: string | null } | null) => ipcRenderer.invoke('set-global-backend', backend) as Promise<{ success: boolean }>,
  getMcpSettings: () => ipcRenderer.invoke('get-mcp-settings') as Promise<any>,
  setMcpSettings: (mcp: any) => ipcRenderer.invoke('set-mcp-settings', mcp) as Promise<{ success: boolean }>,
  addSkillFiles: () => ipcRenderer.invoke('add-skill-files') as Promise<{ success: boolean; error?: string }>,
  removeSkillFiles: () => ipcRenderer.invoke('remove-skill-files') as Promise<{ success: boolean }>,

  // ----- KV Cache Checkpoints -----
  installCardEngine: (cardId: string) => ipcRenderer.invoke('install-card-engine', cardId) as Promise<{ success: boolean; path?: string; error?: string }>,
  cancelCardInstall: (key: string) => ipcRenderer.invoke('cancel-card-install', key) as Promise<{ success: boolean }>,
  getEngineOverrides: () => ipcRenderer.invoke('get-engine-overrides') as Promise<Record<string, Record<string, unknown>>>,
  setEngineOverrides: (engine: string, values: Record<string, unknown>) => ipcRenderer.invoke('set-engine-overrides', engine, values) as Promise<{ success: boolean }>,
  onEngineOverridesChanged: (cb: (all: Record<string, Record<string, unknown>>) => void) => {
    const handler = (_e: unknown, all: Record<string, Record<string, unknown>>) => cb(all)
    ipcRenderer.on('engine-overrides-changed', handler)
    return () => ipcRenderer.removeListener('engine-overrides-changed', handler)
  },
  radianceModel: (modelPath: string) =>
    ipcRenderer.invoke('radiance-model', modelPath) as Promise<{ model?: import('../shared/radianceMemory').RadianceModel; pinLimitMB?: number | null; error?: string }>,
  cardAutoArgs: (engine: string, opts: { modelPath: string; templateName: string; checkpointMode?: string; args: Record<string, unknown> }) =>
    ipcRenderer.invoke('card-auto-args', engine, opts) as Promise<Record<string, unknown>>,
  getKvCacheCheckpoints: () => ipcRenderer.invoke('get-kv-cache-checkpoints') as Promise<any>,
  setKvCacheCheckpoints: (opts: any) => ipcRenderer.invoke('set-kv-cache-checkpoints', opts) as Promise<{ success: boolean }>,
  listExternalCheckpointFolders: () => ipcRenderer.invoke('list-external-checkpoint-folders') as Promise<string[]>,
  addExternalCheckpointFolder: () => ipcRenderer.invoke('add-external-checkpoint-folder'),
  removeExternalCheckpointFolder: (folder: string) => ipcRenderer.invoke('remove-external-checkpoint-folder', folder),
  getMainCheckpointFolder: () => ipcRenderer.invoke('get-main-checkpoint-folder') as Promise<{ folder: string; isDefault: boolean }>,
  setMainCheckpointFolder: (folder: string) => ipcRenderer.invoke('set-main-checkpoint-folder', folder),
  scanRedundantCheckpoints: () => ipcRenderer.invoke('scan-redundant-checkpoints') as Promise<{ file: string; reason: string; tokens: number | null; modelName: string; templateName: string; mode: string }[]>,
  deleteRedundantCheckpoints: (files: string[]) => ipcRenderer.invoke('delete-redundant-checkpoints', files) as Promise<{ success: boolean; deleted: number }>,

  // ----- Sampling presets -----
  listSamplingPresets: () => ipcRenderer.invoke('list-sampling-presets') as Promise<any[]>,
  addSamplingPreset: (name: string, values: any) => ipcRenderer.invoke('add-sampling-preset', name, values) as Promise<any>,
  deleteSamplingPreset: (id: string) => ipcRenderer.invoke('delete-sampling-preset', id) as Promise<{ success: boolean }>,
  starSamplingPreset: (id: string) => ipcRenderer.invoke('star-sampling-preset', id) as Promise<{ success: boolean }>,

  // ----- Harness Manager -----
  getHarnessState: () => ipcRenderer.invoke('harness-get-state') as Promise<HarnessState>,
  setHarnessSettings: (patch: Partial<HarnessSettings>) => ipcRenderer.invoke('harness-set-settings', patch) as Promise<{ success: boolean }>,
  syncHarnessesNow: () => ipcRenderer.invoke('harness-sync-now') as Promise<HarnessState>,
  checkHarnessUpdates: () => ipcRenderer.invoke('harness-check-updates') as Promise<HarnessState>,
  installHarness: (id: string) => ipcRenderer.invoke('harness-install', id) as Promise<{ success: boolean; error?: string }>,
  rebuildHarness: (id: string) => ipcRenderer.invoke('harness-rebuild', id) as Promise<{ success: boolean; error?: string }>,
  removeHarness: (id: string) => ipcRenderer.invoke('harness-remove', id) as Promise<{ success: boolean; error?: string }>,
  updateHarness: (id: string) => ipcRenderer.invoke('harness-update', id) as Promise<{ success: boolean; error?: string }>,
  updateAllHarnesses: () => ipcRenderer.invoke('harness-update-all') as Promise<HarnessState>,
  openHarnessConfig: (id: string) => ipcRenderer.invoke('harness-open-config', id) as Promise<void>,
  onHarnessesChanged: (cb: () => void) => {
    ipcRenderer.removeAllListeners('harnesses-changed')
    ipcRenderer.on('harnesses-changed', () => cb())
  },
  removeHarnessesChangedListener: () => { ipcRenderer.removeAllListeners('harnesses-changed') },

  // ----- Silent backend check listener -----
  onBackendsCheckedSilent: (cb: (data: any) => void) => {
    ipcRenderer.removeAllListeners('backends-checked-silent')
    ipcRenderer.on('backends-checked-silent', (_e, data) => cb(data))
  },

  // Server log stream listener (for the Logs tab)
  onServerLog: (cb: (data: { id: string; name: string; stream: string; line: string; ts: number }) => void) => {
    ipcRenderer.removeAllListeners('server-log')
    ipcRenderer.on('server-log', (_e, data) => cb(data))
  },
  removeServerLogListener: () => ipcRenderer.removeAllListeners('server-log'),
  clearLogs: () => ipcRenderer.invoke('clear-logs'),

  // Backends list changed (e.g. after auto-cleanup of outdated versions).
  onBackendsChanged: (cb: (data: { deleted: string[] }) => void) => {
    ipcRenderer.removeAllListeners('backends-changed')
    ipcRenderer.on('backends-changed', (_e, data) => cb(data))
  },
  removeBackendsChangedListener: () => ipcRenderer.removeAllListeners('backends-changed'),

  onDownloadProgressLegacy: () => {},
  removeDownloadListenerLegacy: () => {}
}
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-expect-error — contextIsolation disabled; attach directly to window.
  window.electron = electronAPI
  // @ts-expect-error — contextIsolation disabled; attach directly to window.
  window.api = api
}
