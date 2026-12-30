import React, { useState, useEffect, useCallback, useRef } from 'react'
import SelectMenu from './SelectMenu'
import { useStore } from '../store/useStore'
import {
  HardDrive, Download, Trash, RefreshCw, Loader2, ChevronDown, Terminal,
  Bell, BellOff, Folder, Monitor, Moon, Sun, Plus, Link2,
  AlertCircle, ExternalLink, Cpu, Layers, Database, Key, ChevronUp, Hammer, GitBranch, Settings as SettingsIcon } from 'lucide-react'
import CommandsEditor from './CommandsEditor'
import ExternalFolderList from './ExternalFolderList'
import McpSettingsSection from './McpSettingsSection'
import WebUiSettings from './WebUiSettings'
import EngineCardsSection from './EngineCardsSection'
import CollapsibleGroup from './CollapsibleGroup'
import EngineAdoptionNotes from './EngineAdoptionNotes'
import AppUpdateSection from './AppUpdateSection'
import LaunchSettingsSection from './LaunchSettingsSection'
import ReverseProxySettings from './ReverseProxySettings'
import AgentMessagingSettings from './AgentMessagingSettings'
import DataSyncSection from './DataSyncSection'
import { useDragReorder } from '../hooks/useDragReorder'
import { GripVertical } from 'lucide-react'
import HarnessManagerSection from './HarnessManagerSection'
import { changeTheme } from '../hooks/useTheme'
import { formatBytes } from '../utils/format'
import SegmentedToggle from './SegmentedToggle'
import SourceBuildPanel from './SourceBuildPanel'
import { ENGINES, engineDef, engineOf, type EngineId } from '../../../shared/engines'
import { hostPlatform } from './SourceBuildPanel'
import { cardInstallMode, cardSupportsPlatform, cardUnsupportedMessage } from '../../../shared/engineCard'
import type { StrataSettings, EngineInstallMode } from '../../../shared/types'
import type { EngineCleanupSettings } from '../../../shared/engineCleanup'
import { pickDefaultAsset, setLastAssetType } from '../utils/backendAssetPref'
import type { ThemePref, TrackedBackend, TrackedBackendRelease, RedundantCheckpoint, BackendVersion } from '../../../shared/types'

const NOTIF_KEY = 'hexllama_update_notify'

const TAB_KEY = 'xlm_settings_tab'
const SETTINGS_TABS = [
  { id: 'general', label: 'General' },
  { id: 'models', label: 'Models' },
  { id: 'engines', label: 'Engines' },
  { id: 'harnesses', label: 'Harnesses' },
  { id: 'mcp', label: 'MCP and Skills' }
] as const
type SettingsTab = typeof SETTINGS_TABS[number]['id']

function getSettingsTab(): SettingsTab {
  const saved = localStorage.getItem(TAB_KEY)
  return SETTINGS_TABS.find(t => t.id === saved)?.id ?? 'general'
}

function getNotifPref(): 'banner' | 'manual' {
  return (localStorage.getItem(NOTIF_KEY) as 'banner' | 'manual') || 'banner'
}

export default function SettingsView() {
  const {
    backends, activeBackend, switchBackend, setBackends,
    releaseInfo, downloadProgress, setDownloadProgress,
    setModels, compactSidebarEnabled, setCompactSidebarEnabled,
    theme, systemTheme,
    externalModelFolders, externalBackendFolders,
    mainModelFolder, mainBackendFolder,
    trackedBackends, trackerResults, checkingAllBackends,
    setExternalModelFolders, setExternalBackendFolders,
    setMainModelFolder, setMainBackendFolder, setTrackedBackends,
    setTrackerResult, setCheckingAllBackends, engineUpdating, setView, setLogsSource,
    kvCacheCheckpoints, setKvCacheCheckpoints,
    modelDefaults, setModelDefaults, engineGlobals, setEngineGlobals
  } = useStore()

  const [tab, setTab] = useState<SettingsTab>(getSettingsTab)
  function selectTab(next: SettingsTab) {
    setTab(next)
    localStorage.setItem(TAB_KEY, next)
  }
  const [selectedAssetByUrl, setSelectedAssetByUrl] = useState<Record<string, string>>({})
  const [expandedEditor, setExpandedEditor] = useState<string | null>(null)
  const [notifPref, setNotifPref] = useState<'banner' | 'manual'>(getNotifPref())
  const [customBackendLink, setCustomBackendLink] = useState('')
  const [customBackendErr, setCustomBackendErr] = useState('')
  // Engine override for the Add dialog: '' = detect from the repository.
  const [customEngine, setCustomEngine] = useState<'' | EngineId>('')
  const [installedOpen, setInstalledOpen] = useState(false)
  const [gitBusy, setGitBusy] = useState<Record<string, string>>({})
  const [gitError, setGitError] = useState<Record<string, string>>({})
  const [engineSettings, setEngineSettings] = useState<{
    autoUpdateTrackedEngines: boolean; engineCleanup: EngineCleanupSettings; engineInstallModes: Record<string, EngineInstallMode>; autoUpdateBuildTools: boolean; buildToolsOnPath: boolean; rocmChannel: 'stable' | 'nightly'; rocmSource: 'tarball' | 'pip'; strata: StrataSettings; strataDataDir: string
    strataRememberedDataDir: string | null; gitAvailable: boolean
  } | null>(null)
  const refreshEngineSettings = useCallback(async () => {
    try { setEngineSettings(await window.api.getEngineSettings()) } catch {}
  }, [])
  // The Strata data folder shown here depends on the main engines folder.
  useEffect(() => { refreshEngineSettings() }, [refreshEngineSettings, mainBackendFolder])
  // Checkpoints flagged by the last redundant-checkpoint scan (see
  // scan-redundant-checkpoints) -- re-run on mount and whenever the
  // Model/Model-Template mode changes, since both are exactly the moments a
  // previously-fine checkpoint can become redundant.
  const [redundantCheckpoints, setRedundantCheckpoints] = useState<RedundantCheckpoint[]>([])
  const [deletingCheckpoints, setDeletingCheckpoints] = useState(false)
  const kvCacheCheckpointsRef = useRef(kvCacheCheckpoints)
  useEffect(() => { kvCacheCheckpointsRef.current = kvCacheCheckpoints }, [kvCacheCheckpoints])
  const refreshRedundantCheckpoints = useCallback(async () => {
    try {
      const found = await window.api.scanRedundantCheckpoints()
      if (found.length > 0 && kvCacheCheckpointsRef.current.autoDeleteRedundant) {
        await window.api.deleteRedundantCheckpoints(found.map(c => c.file))
        setRedundantCheckpoints([])
        return
      }
      setRedundantCheckpoints(found)
    } catch { setRedundantCheckpoints([]) }
  }, [])
  useEffect(() => { refreshRedundantCheckpoints() }, [refreshRedundantCheckpoints, kvCacheCheckpoints.mode])
  // Which tracked backend's asset-type dropdown is open (at most one at a
  // time). Closed on any click outside a ".asset-picker" element.
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null)
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (!(e.target as HTMLElement).closest('.asset-picker')) setOpenDropdownId(null)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    if (releaseInfo?.assets.length) {
      // legacy single release uses key 'llama-cpp'
      if (!selectedAssetByUrl['llama-cpp']) {
        setSelectedAssetByUrl(prev => ({ ...prev, 'llama-cpp': pickDefaultAsset('llama-cpp', releaseInfo.assets) }))
      }
    }
  }, [releaseInfo, selectedAssetByUrl])

  async function refreshModels() {
    const m = await window.api.listModels()
    setModels(m)
  }

  const [ghStatus, setGhStatus] = useState<{ hasToken: boolean; encrypted: boolean } | null>(null)
  const [ghTokenInput, setGhTokenInput] = useState('')
  const [ghBusy, setGhBusy] = useState(false)
  const [ghMessage, setGhMessage] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    window.api.getGithubTokenStatus().then(setGhStatus).catch(() => {})
  }, [])

  async function handleSaveGithubToken() {
    setGhBusy(true)
    setGhMessage(null)
    try {
      const res = await window.api.setGithubToken(ghTokenInput)
      if (!res.success) {
        setGhMessage({ ok: false, text: res.error || 'Could not save the token.' })
        return
      }
      setGhTokenInput('')
      setGhStatus(await window.api.getGithubTokenStatus())
      setGhMessage({ ok: true, text: `Token saved${res.limit ? ` (limit: ${res.limit} requests/hour)` : ''}.` })
      handleCheckAllBackends()
    } finally {
      setGhBusy(false)
    }
  }

  async function handleRemoveGithubToken() {
    await window.api.clearGithubToken()
    setGhStatus(await window.api.getGithubTokenStatus())
    setGhMessage(null)
  }

  function handleNotifPref(pref: 'banner' | 'manual') {
    setNotifPref(pref)
    localStorage.setItem(NOTIF_KEY, pref)
  }

  async function handleSwitchBackend(backendId: string) {
    const b = backends.find(x => x.id === backendId || x.name === backendId)
    if (!b) return
    if (engineOf(b) !== 'llama.cpp') {
      setEngineGlobals({ ...engineGlobals, [engineOf(b)]: { backendKey: b.backendKey } })
      window.api.setGlobalEngineBackend(engineOf(b), b.backendKey).catch(() => {})
      return
    }
    window.api.setGlobalBackend({ backendKey: b.backendKey, backendVersion: b.name, backendType: b.backendType ?? null }).catch(() => {})
    await switchBackend(b)
  }

  // Hands an engine to the tracker, or keeps it by hand (see set-engine-tracked in ipc.ts).
  async function handleToggleTracked(b: BackendVersion) {
    const res = await window.api.setEngineTracked(b.id, !b.tracked)
    if (!res.success) alert(res.error ?? 'Could not change that engine.')
    else if (res.notice) alert(res.notice)
    setBackends(await window.api.listBackends())
  }

  async function handleDeleteBackend(backendId: string) {
    const b = backends.find(x => x.id === backendId)
    if (!b) return
    if (!confirm(`Delete backend "${b.displayName}"? This will remove all files in that version folder.`)) return
    const res = await window.api.deleteBackend(backendId)
    if (res.success) {
      const updated = await window.api.listBackends()
      setBackends(updated)
    } else alert('Delete failed: ' + res.error)
  }

  // Global "Check for updates" across ALL tracked backends.
  const handleCheckAllBackends = useCallback(async () => {
    setCheckingAllBackends(true)
    try {
      const { results } = await window.api.checkAllBackends()
      for (const r of results) setTrackerResult(r)
    } finally {
      setCheckingAllBackends(false)
    }
  }, [setCheckingAllBackends, setTrackerResult])

  async function handleAddTrackedBackend() {
    setCustomBackendErr('')
    const link = customBackendLink.trim()
    if (!link) return
    const res = await window.api.addTrackedBackend(link, customEngine || undefined)
    if (res.success && res.tracked) {
      setTrackedBackends([...trackedBackends, res.tracked])
      setCustomBackendLink('')
      // Immediately check the newly added backend so the user sees its release.
      handleCheckAllBackends()
    } else {
      setCustomBackendErr(res.error || 'Failed to add')
    }
  }

  // Git engines (Strata) are cloned and updated with git; the state shown in
  // the tracker is the clone, not release assets.
  async function runGitAction(t: TrackedBackend, kind: 'install' | 'update' | 'rebuild') {
    setGitBusy(b => ({ ...b, [t.id]: kind }))
    setGitError(e => ({ ...e, [t.id]: '' }))
    try {
      const res = kind === 'install' ? await window.api.installGitEngine(t.id) : await window.api.updateGitEngine(t.id, { pull: kind === 'update' })
      if (!res.success) setGitError(e => ({ ...e, [t.id]: res.error || 'Failed' }))
      setBackends(await window.api.listBackends())
      const updated = await window.api.checkTrackedBackend(t.id)
      if (!('error' in updated)) setTrackerResult(updated)
    } finally {
      setGitBusy(b => { const n = { ...b }; delete n[t.id]; return n })
    }
  }

  async function handleRemoveTrackedBackend(t: TrackedBackend) {
    if (t.isDefault) { alert('Built-in backends cannot be removed.'); return }
    if (t.fromCard) { alert('This entry comes from an engine card. Remove the card to remove it.'); return }
    if (!confirm(`Stop tracking "${t.name}"? Already-downloaded versions are kept.`)) return
    const res = await window.api.removeTrackedBackend(t.id)
    if (res.success) setTrackedBackends(trackedBackends.filter(x => x.id !== t.id))
  }

  async function handleDownloadAsset(t: TrackedBackend, asset: { name: string; downloadUrl: string }, release: TrackedBackendRelease) {
    const versionHint = release.tagName || asset.name.replace(/\.(zip|tar\.gz)$/i, '')
    // Resolves once this download has actually run -- if another download
    // (for this backend or any other) is already in progress, the main
    // process queues this one and runs it automatically afterwards, sending
    // 'queued' progress events (position in line) in the meantime.
    const res = await window.api.downloadRelease({
      url: asset.downloadUrl,
      version: versionHint,
      assetName: asset.name,
      backendKey: t.folderName,
      trackedId: t.id
    })
    setDownloadProgress(`${t.id}::${asset.name}`, null)
    if (res.success) {
      const backendsData = await window.api.listBackends()
      setBackends(backendsData)
      // Refresh just this backend's tracker result so its badges reflect
      // the install that just happened, without a full "Check for updates
      // (all engines)" pass.
      const updated = await window.api.checkTrackedBackend(t.id)
      if (!('error' in updated)) setTrackerResult(updated)
    } else if (res.error !== 'Cancelled') alert(`Download failed: ${res.error}`)
  }

  // Queues every already-installed-but-outdated variant for one backend
  // (e.g. both "vulkan" and "cuda" if you have both and a new release
  // shipped for the fork). Fresh (never-installed) variants are left alone
  // -- this is an update, not an install-everything button.
  async function handleUpdateBackend(t: TrackedBackend, release: TrackedBackendRelease) {
    const outdated = release.assets.filter(a => a.status === 'outdated')
    if (!outdated.length) return
    await Promise.all(outdated.map(async asset => {
      const res = await window.api.downloadRelease({
        url: asset.downloadUrl,
        version: release.tagName || asset.name.replace(/\.(zip|tar\.gz)$/i, ''),
        assetName: asset.name,
        backendKey: t.folderName,
        trackedId: t.id
      })
      setDownloadProgress(`${t.id}::${asset.name}`, null)
      return res
    }))
    const backendsData = await window.api.listBackends()
    setBackends(backendsData)
    const updated = await window.api.checkTrackedBackend(t.id)
    if (!('error' in updated)) setTrackerResult(updated)
  }

  // Global equivalent of handleUpdateBackend: every outdated variant across
  // every tracked backend.
  async function handleUpdateAll() {
    // One implementation in the main process, shared with the auto-update
    // switch: release engines re-download their outdated variants, git
    // engines are updated in place.
    await window.api.updateTrackedEngines()
    setBackends(await window.api.listBackends())
    const results = await Promise.all(trackedBackends.map(t => window.api.checkTrackedBackend(t.id)))
    for (const r of results) if (!('error' in r)) setTrackerResult(r)
  }

  // `platform` is set for builds made for another OS than this machine's.
  async function handleDeleteBackendType(t: TrackedBackend, asset: { name: string; type?: string }, platform?: string) {
    if (!asset.type) return
    const what = platform ? `${platform} build of type "${asset.type}"` : `installed "${asset.type}" build`
    if (!confirm(`Delete the ${what} of "${t.name}"? This removes it from disk.`)) return
    const res = await window.api.deleteBackendType(t.folderName, asset.type, platform)
    if (res.success) {
      const backendsData = await window.api.listBackends()
      setBackends(backendsData)
      const updated = await window.api.checkTrackedBackend(t.id)
      if (!('error' in updated)) setTrackerResult(updated)
    } else alert(`Delete failed: ${res.error}`)
  }

  async function handleSetTheme(t: ThemePref) {
    await changeTheme(t)
  }

  // A card engine is only built, unless its card offers releases (and the entry is not a hand-added branch).
  const isCardEntry = (t: TrackedBackend) => t.kind === 'git' && engineOf(t) !== 'strata'
  const cardOffersReleases = (t: TrackedBackend) => isCardEntry(t) && !!ENGINES[engineOf(t)]?.card?.release && !(t.branch && !t.fromCard)

  // A card engine whose card says it does not run on this system: shown, but nothing is offered for it.
  const unsupportedCard = (t: TrackedBackend) => {
    const card = isCardEntry(t) ? ENGINES[engineOf(t)]?.card : undefined
    return card && !cardSupportsPlatform(card, hostPlatform()) ? card : null
  }
  const OS_NAMES: Record<string, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }
  // Installs this system cannot run (another OS's clone, or any install of an engine it is not supported on): seen, not used.
  const otherInstallsLine = (r: TrackedBackendRelease | undefined) => r?.otherInstalls && r.otherInstalls.length > 0 ? (
    <div className="text-sm" style={{ color: 'var(--text-muted)' }} title="Made on another system, so it cannot run here. Delete its folder in the engines folder to remove it.">
      Installed for another system: {r.otherInstalls.map(o => `${o.os ? OS_NAMES[o.os] ?? o.os : 'download'} ${o.version}`).join(', ')}
    </div>
  ) : null

  function installModeOf(t: TrackedBackend): EngineInstallMode {
    const chosen = engineSettings?.engineInstallModes?.[t.id] === 'source' ? 'source' : 'binary'
    if (isCardEntry(t)) return cardInstallMode(ENGINES[engineOf(t)]?.card, t, chosen)
    return chosen
  }

  const anySourceMode = trackedBackends.some(t => t.kind !== 'git' && installModeOf(t) === 'source')

  async function handleSetInstallMode(t: TrackedBackend, mode: EngineInstallMode) {
    await window.api.setEngineInstallMode(t.id, mode)
    await refreshEngineSettings()
    const updated = await window.api.checkTrackedBackend(t.id)
    if ('trackedId' in updated) setTrackerResult(updated)
  }

  async function handleSourceChanged(t: TrackedBackend) {
    setBackends(await window.api.listBackends())
    const updated = await window.api.checkTrackedBackend(t.id)
    if (!('error' in updated)) setTrackerResult(updated)
  }

  // One Repo block per repository: the entries that follow different branches
  // of it are listed inside it, the default-branch entry first.
  const trackerGroups: TrackedBackend[][] = []
  for (const t of trackedBackends) {
    const group = trackerGroups.find(g => g[0].repo.toLowerCase() === t.repo.toLowerCase())
    if (group) group.push(t)
    else trackerGroups.push([t])
  }
  for (const g of trackerGroups) g.sort((a, b) => (a.branch ? 1 : 0) - (b.branch ? 1 : 0))
  const groupKey = (g: TrackedBackend[]) => g[0].repo.toLowerCase()
  const trackerDrag = useDragReorder(trackerGroups.map(groupKey), keys => {
    const next = keys.flatMap(k => trackerGroups.find(g => groupKey(g) === k) ?? [])
    setTrackedBackends(next)
    void window.api.reorderTrackedBackends(next.map(t => t.id))
  })

  function renderEntryButtons(t: TrackedBackend) {
    const release = trackerResults[t.id]
    const otherMode: EngineInstallMode = installModeOf(t) === 'source' ? 'binary' : 'source'
    const otherModeLabel = otherMode === 'source' ? 'Build from Source' : 'Download Binary'
    const otherHasBuild = !!release?.installedKinds?.[otherMode]
    return (
      <>
        {(t.kind !== 'git' || cardOffersReleases(t)) && !unsupportedCard(t) && (
          <button
            className={`btn btn-ghost btn-icon${otherHasBuild ? ' install-mode-has-build' : ''}`}
            onClick={() => handleSetInstallMode(t, otherMode)}
            title={`Switch to ${otherModeLabel}${otherHasBuild ? ` (${otherMode === 'source' ? 'a compiled build' : 'a downloaded build'} is installed)` : ''}`}
          >
            {otherMode === 'source' ? <Hammer size={14} /> : <Download size={14} />}
          </button>
        )}
        {release?.url && (
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => window.api.openExternal(release.url)}
            title={release.source ? 'Open on GitHub' : 'Open release on GitHub'}
          >
            <ExternalLink size={14} />
          </button>
        )}
        {!t.isDefault && !t.fromCard && (
          <button
            className="btn btn-ghost btn-icon text-danger"
            onClick={() => handleRemoveTrackedBackend(t)}
            title={t.branch ? 'Stop tracking this branch' : 'Stop tracking this fork'}
          >
            <Trash size={14} />
          </button>
        )}
      </>
    )
  }

  function renderTrackerEntry(t: TrackedBackend) {
    const release = trackerResults[t.id]
    const loadingThis = checkingAllBackends && !release
    const selectedUrl = selectedAssetByUrl[t.id] || pickDefaultAsset(t.id, release?.assets || [])
    const selectedAsset = release?.assets.find(a => a.downloadUrl === selectedUrl)
    // Progress is keyed per (backend, asset) -- several of this
    // backend's own variants can be queued/downloading at once (via
    // Update), so only the currently-SELECTED asset's progress is
    // shown inline next to the Download button.
    const outdatedAssets = release?.assets.filter(a => a.status === 'outdated') || []
    // Every asset of this backend that's currently queued or
    // downloading, regardless of which one is selected in the
    // dropdown right now -- switching the dropdown selection must
    // never hide the fact that something is still working in the
    // background (this drives both the "N builds..." list below and
    // the busy state on the primary button when it IS the selected
    // one).
    const busyAssets = release?.assets.filter(a => downloadProgress[`${t.id}::${a.name}`]) || []
    const otherBusyAssets = busyAssets.filter(a => a.name !== selectedAsset?.name)
    const gitBusyNow = !!gitBusy[t.id] || !!engineUpdating[t.id]
    // A card engine is built after the clone (the card's install steps), and says so in the Logs tab.
    const cardEngine = isCardEntry(t)
    const installMode = installModeOf(t)
    // A result from before the install method was switched is not shown as
    // if it described the current one.
    // (A card engine reports its source status as `git`.)
    const wrongMode = !!release && !release.error && !release.needsSource && (t.kind !== 'git' ? (installMode === 'source') !== !!release.source : cardOffersReleases(t) && (installMode === 'source') !== !!release.git)
    return (
      <>
      {unsupportedCard(t) ? (
        <div className="tracker-release" style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
          <span><AlertCircle size={13} style={{ display: 'inline', marginRight: 6 }} />{cardUnsupportedMessage(unsupportedCard(t)!)}</span>
          {otherInstallsLine(release)}
        </div>
      ) : loadingThis || wrongMode ? (
        <div className="tracker-release" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Loader2 size={13} className="spin" /> {installMode === 'source' ? 'Checking GitHub for the latest commit...' : 'Checking GitHub for releases...'}
        </div>
      ) : release?.needsSource ? (
        <div className="tracker-release" style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
          <span>
            <AlertCircle size={13} style={{ display: 'inline', marginRight: 6 }} />
            {release.needsSource === 'branch'
              ? `Binaries are published per release, not per branch, so "${t.branch}" can only be built from source.`
              : release.needsSource === 'no-asset'
                ? 'No release of this repository has a download for this machine. Build it from source instead?'
                : 'This repository has no releases, so there is no binary to download. Build it from source instead?'}
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => handleSetInstallMode(t, 'source')}>
            <Hammer size={13} /> Switch to Build from Source
          </button>
        </div>
      ) : release?.error ? (
        <div className="tracker-release" style={{ color: 'var(--danger)' }}>
          <AlertCircle size={13} style={{ display: 'inline', marginRight: 6 }} />
          Error: {release.error}
        </div>
      ) : release ? (
        <>
          <div className="tracker-release">
            <strong>{release.name || release.tagName}</strong>
            {release.publishedAt && (
              <span style={{ marginLeft: 8, color: 'var(--text-muted)' }}>
                Published: {new Date(release.publishedAt).toLocaleDateString()}
              </span>
            )}
            {release.isNewer === false && <span className="up-to-date">✓ Up to date</span>}
            {release.isNewer === true && <span className="new-badge">Update available</span>}
          </div>
          {release.source && t.kind !== 'git' && (
            <SourceBuildPanel
              t={t}
              release={release}
              autoUpdateTools={engineSettings?.autoUpdateBuildTools !== false}
                        rocmSource={engineSettings?.rocmSource ?? 'tarball'}
              onChanged={() => handleSourceChanged(t)}
              onDeleteType={type => handleDeleteBackendType(t, { name: type, type })}
            />
          )}
          {t.kind === 'git' && !cardEngine && release.git && (
            <div className="tracker-assets-row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              {release.git.installed ? (
                <>
                  <span style={{ fontSize: 12 }}>Installed: <strong>{release.git.localVersion}</strong></span>
                  {/* Only when there is something to pull (or while pulling). With no release
                      tag to compare against, whether there is an update is not known, so the
                      button stays as the manual way to pull the branch. */}
                  {(release.git.updateAvailable || !release.git.latestTag || gitBusyNow) && (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={gitBusyNow}
                      onClick={() => runGitAction(t, 'update')}
                      title="git fetch and fast-forward (or reset) to the upstream branch"
                    >
                      {(gitBusy[t.id] === 'update' || !!engineUpdating[t.id]) ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} {gitBusyNow ? 'Updating...' : 'Update now'}
                    </button>
                  )}
                </>
              ) : (
                <button className="btn btn-primary btn-sm" disabled={gitBusyNow} onClick={() => runGitAction(t, 'install')}>
                  {gitBusy[t.id] === 'install' ? <Loader2 size={13} className="spin" /> : <Download size={13} />} {gitBusy[t.id] === 'install' ? 'Cloning...' : 'Install (git clone)'}
                </button>
              )}
              {engineSettings && !engineSettings.gitAvailable && (
                <span style={{ fontSize: 12, color: 'var(--warning)' }}>git was not found on PATH.</span>
              )}
              {gitError[t.id] && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{gitError[t.id]}</span>}
            </div>
          )}
          {cardEngine && otherInstallsLine(release)}
          {cardEngine && release.git && (
            // The same buttons as a llama.cpp entry built from source: Build from source,
            // Update & Rebuild (only when the branch is ahead), Rebuild (as it is).
            <div className="tracker-assets-row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              {gitBusyNow ? (
                <div className="text-sm flex items-center gap-3" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 size={14} className="spin" />
                  {release.git.installed ? 'Building...' : 'Cloning and building...'}
                  <button className="btn btn-ghost btn-sm text-danger" style={{ padding: '0 8px' }} onClick={() => window.api.cancelCardInstall(t.id)}>Cancel</button>
                  <button className="btn btn-ghost btn-sm" style={{ padding: '0 8px' }} onClick={() => { setLogsSource(`build:${t.id}:install`); setView('logs') }} title="Show this build's output in the Logs tab">
                    <Terminal size={13} /> Logs
                  </button>
                </div>
              ) : release.git.installed ? (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 12 }}>Installed: <strong>{release.git.localVersion}</strong></span>
                  {release.git.updateAvailable && (
                    <button className="btn btn-primary btn-sm" onClick={() => runGitAction(t, 'update')} title="Pull the branch, then run the install steps again">
                      <RefreshCw size={13} /> Update &amp; Rebuild
                    </button>
                  )}
                  <button className="btn btn-secondary btn-sm" onClick={() => runGitAction(t, 'rebuild')} title="Run the install steps again on the source as it is now, without pulling the branch">
                    <Hammer size={13} /> Rebuild
                  </button>
                </div>
              ) : (
                <button className="btn btn-primary btn-sm" onClick={() => runGitAction(t, 'install')} title="Clone the repository and run the card's install steps">
                  <Hammer size={13} /> Build from source
                </button>
              )}
              {engineSettings && !engineSettings.gitAvailable && (
                <span style={{ fontSize: 12, color: 'var(--warning)' }}>git was not found on PATH.</span>
              )}
              {gitError[t.id] && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{gitError[t.id]}</span>}
            </div>
          )}
          {(release.assets.length > 0 || (release.otherPlatform?.length ?? 0) > 0) && (
            <div className="tracker-assets-row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <div className={`asset-picker select-menu select-menu-field${openDropdownId === t.id ? ' open' : ''}`} style={{ minWidth: 260 }}>
                <button
                  type="button"
                  className="btn btn-secondary select-menu-btn"
                  onClick={() => setOpenDropdownId(openDropdownId === t.id ? null : t.id)}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedAsset ? `${selectedAsset.name} (${formatBytes(selectedAsset.size)})` : 'Select a build...'}
                  </span>
                  {openDropdownId === t.id ? <ChevronUp size={13} style={{ flexShrink: 0 }} /> : <ChevronDown size={13} style={{ flexShrink: 0 }} />}
                </button>
                {openDropdownId === t.id && (
                  <div
                    className="asset-dropdown-menu"
                    style={{
                      position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20,
                      marginTop: 4, background: 'var(--surface-2, var(--surface))', border: '1px solid var(--border)',
                      borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.25)', maxHeight: 280, overflowY: 'auto'
                    }}
                  >
                    {release.assets.map(a => (
                      <div
                        key={a.downloadUrl}
                        onClick={() => {
                          setSelectedAssetByUrl(prev => ({ ...prev, [t.id]: a.downloadUrl }))
                          setLastAssetType(t.id, a.name)
                          setOpenDropdownId(null)
                        }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
                          cursor: 'pointer', borderBottom: '1px solid var(--border)'
                        }}
                        onMouseEnter={e => (e.currentTarget.style.background = 'var(--hover, rgba(255,255,255,.05))')}
                        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                      >
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>
                          {a.name} <span style={{ color: 'var(--text-muted)' }}>({formatBytes(a.size)})</span>
                        </span>
                        {downloadProgress[`${t.id}::${a.name}`] ? (
                          <Loader2 size={12} className="spin" style={{ flexShrink: 0, color: 'var(--text-muted)' }} />
                        ) : a.status !== 'not-installed' ? (
                          <button
                            className="btn btn-ghost btn-icon text-danger"
                            onClick={e => { e.stopPropagation(); handleDeleteBackendType(t, a) }}
                            title={`Delete installed "${a.type}" build`}
                            style={{ flexShrink: 0, padding: 2 }}
                          >
                            <Trash size={12} />
                          </button>
                        ) : null}
                      </div>
                    ))}
                    {(release.otherPlatform || []).map(o => (
                      <div
                        key={`${o.platform}::${o.type}::${o.version}`}
                        title={`Made for ${o.platform}, so it cannot run on this machine. Listed so it can be removed.`}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: '1px solid var(--border)', opacity: 0.75 }}
                      >
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>
                          {o.type} <span style={{ color: 'var(--text-muted)' }}>({o.platform} build {o.version}, installed)</span>
                        </span>
                        <button
                          className="btn btn-ghost btn-icon text-danger"
                          onClick={e => { e.stopPropagation(); handleDeleteBackendType(t, { name: o.type, type: o.type }, o.platform) }}
                          title={`Delete the ${o.platform} "${o.type}" build`}
                          style={{ flexShrink: 0, padding: 2 }}
                        >
                          <Trash size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {(() => {
                const myProgress = selectedAsset ? downloadProgress[`${t.id}::${selectedAsset.name}`] : undefined
                const isQueued = myProgress?.phase === 'queued'
                const isActive = !!myProgress && !isQueued
                return isQueued ? (
                  <div className="text-sm flex items-center gap-3" style={{ color: 'var(--text-muted)' }}>
                    <Loader2 size={14} className="spin" />
                    {`Queued (#${myProgress?.queuePosition || 1})`}
                    <button
                      className="btn btn-ghost btn-sm text-danger"
                      onClick={() => { window.api.cancelBackendDownload(t.id, selectedAsset?.name); setDownloadProgress(`${t.id}::${selectedAsset?.name}`, null) }}
                      style={{ padding: '0 8px' }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : isActive ? (
                  <div className="text-sm flex items-center gap-3" style={{ color: 'var(--text-muted)' }}>
                    <Loader2 size={14} className="spin" />
                    {myProgress?.phase === 'extracting' ? 'Extracting...' : `Downloading... ${myProgress?.percent || 0}%`}
                    <button
                      className="btn btn-ghost btn-sm text-danger"
                      onClick={() => { window.api.cancelBackendDownload(t.id, selectedAsset?.name); setDownloadProgress(`${t.id}::${selectedAsset?.name}`, null) }}
                      style={{ padding: '0 8px' }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => selectedAsset && handleDownloadAsset(t, selectedAsset, release)}
                      disabled={!selectedAsset}
                    >
                      <Download size={13} /> {selectedAsset?.status === 'installed' ? 'Re-download' : 'Download'}
                    </button>
                    {outdatedAssets.length > 0 && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleUpdateBackend(t, release)}
                        title={`Update ${outdatedAssets.length} installed build${outdatedAssets.length === 1 ? '' : 's'}`}
                      >
                        <RefreshCw size={13} /> Update ({outdatedAssets.length})
                      </button>
                    )}
                  </div>
                )
              })()}
              {/* Any OTHER build of this backend that's queued/downloading in the
                  background -- shown regardless of which one is currently selected
                  in the dropdown above, so switching selection never hides the fact
                  that something is still working. */}
              {otherBusyAssets.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%' }}>
                  {otherBusyAssets.map(a => {
                    const p = downloadProgress[`${t.id}::${a.name}`]
                    const label = p?.phase === 'queued'
                      ? `Queued (#${p.queuePosition || 1})`
                      : p?.phase === 'extracting' ? 'Extracting...' : `Downloading... ${p?.percent || 0}%`
                    return (
                      <div key={a.name} className="text-sm flex items-center gap-3" style={{ color: 'var(--text-muted)' }}>
                        <Loader2 size={13} className="spin" />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.type}: {label}</span>
                        <button
                          className="btn btn-ghost btn-sm text-danger"
                          onClick={() => { window.api.cancelBackendDownload(t.id, a.name); setDownloadProgress(`${t.id}::${a.name}`, null) }}
                          style={{ padding: '0 8px' }}
                        >
                          Cancel
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="tracker-release" style={{ color: 'var(--text-muted)' }}>
          Click "Check for updates" to query GitHub for the latest release.
        </div>
      )}
      </>
    )
  }

  const anyUpdatesDetected = trackedBackends.some(t => trackerResults[t.id]?.assets?.some(a => a.status === 'outdated') || trackerResults[t.id]?.source?.builds.some(b => b.outdated) || (t.kind === 'git' && trackerResults[t.id]?.git?.updateAvailable))

  return (
    <div className="max-w-3xl">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">Manage llama.cpp backends, models and appearance</p>
        </div>
      </div>

      <div className="tab-bar">
        {SETTINGS_TABS.map(t => (
          <button key={t.id} type="button" className={`tab-item${tab === t.id ? ' active' : ''}`} onClick={() => selectTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {tab === 'general' && (
        <>
          {/* Appearance / Theme */}
          <div className="settings-section">
            <div className="settings-section-title"><Monitor /> Appearance</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Choose how XLM Studio looks. <strong>Match System</strong> follows your OS theme.
                If the system theme can't be detected, it falls back to Dark.
              </p>
              <div className="theme-segmented">
                <button
                  className={`theme-segmented-btn ${theme === 'system' ? 'active' : ''}`}
                  onClick={() => handleSetTheme('system')}
                  title="Follow the operating system theme"
                >
                  <Monitor size={14} /> Match System
                  {theme === 'system' && (
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 4 }}>
                      ({systemTheme})
                    </span>
                  )}
                </button>
                <button
                  className={`theme-segmented-btn ${theme === 'dark' ? 'active' : ''}`}
                  onClick={() => handleSetTheme('dark')}
                  title="Always use dark theme"
                >
                  <Moon size={14} /> Dark
                </button>
                <button
                  className={`theme-segmented-btn ${theme === 'light' ? 'active' : ''}`}
                  onClick={() => handleSetTheme('light')}
                  title="Always use light theme"
                >
                  <Sun size={14} /> Light
                </button>
              </div>
            </div>
          </div>

          {/* Notifications */}
          <div className="settings-section">
            <div className="settings-section-title"><Bell /> Update Notifications</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Choose how you'd like to be informed when a new version of llama.cpp is available.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className={`launch-mode-btn ${notifPref === 'banner' ? 'active' : ''}`} onClick={() => handleNotifPref('banner')}>
                  <Bell size={13} /> Show Banner Automatically
                </button>
                <button className={`launch-mode-btn ${notifPref === 'manual' ? 'active' : ''}`} onClick={() => handleNotifPref('manual')}>
                  <BellOff size={13} /> Check Manually Only
                </button>
              </div>
            </div>
          </div>

          {/* App behavior */}
          <div className="settings-section">
            <div className="settings-section-title"><Layers /> Behavior</div>
            <div className="settings-row">
              <div>
                <div className="settings-row-label">Open Chat UI automatically on Template startup</div>
                <div className="settings-row-sub">
                  "Open Chat" is always available once a Template is running, whether or not this is on.
                </div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle">
                  <input type="checkbox" checked={modelDefaults.autoOpenChatUI === true} onChange={async (e) => {
                    const d = { ...modelDefaults, autoOpenChatUI: e.target.checked }
                    setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                  }} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
              <div>
                <div className="settings-row-label">Memory calculation basis</div>
                <div className="settings-row-sub">
                  Which VRAM and RAM figures estimates use: what is free right now (refreshed every 10 s), or the installed total.
                </div>
              </div>
              <SegmentedToggle
                options={[
                  { value: 'current', label: 'Current free memory' },
                  { value: 'total', label: 'Installed total' }
                ]}
                value={modelDefaults.useCurrentMemState === false ? 'total' : 'current'}
                onChange={async (v) => {
                  const d = { ...modelDefaults, useCurrentMemState: v === 'current' }
                  setModelDefaults(d); try { await window.api?.setModelDefaults?.(d) } catch {}
                }}
              />
              {modelDefaults.useCurrentMemState === false && (
                <div style={{ fontSize: 11, color: 'var(--warning)', lineHeight: 1.5 }}>
                  With the installed total, estimates ignore what else is using memory. Consider "Current free memory" for stability when using the device alongside a running model.
                </div>
              )}
            </div>
          </div>

          <ReverseProxySettings />

          <AgentMessagingSettings />

          <WebUiSettings />

          {/* GitHub access token */}
          <div className="settings-section">
            <div className="settings-section-title"><Key /> GitHub Access</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                GitHub update checks (engines, harnesses) use GitHub's API, which allows only 60 anonymous requests per hour per IP address.
                Behind a VPN or WARP that quota is often already used up. A personal access token raises it to 5,000 per hour.
                It needs no permissions or scopes: create a fine-grained token with public repository read-only access.
              </p>
              <button className="btn btn-ghost" onClick={() => window.api.openExternal('https://github.com/settings/personal-access-tokens/new')}>
                <ExternalLink size={13} /> Create a token on GitHub
              </button>
              {ghStatus?.hasToken ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: 'var(--success)' }}>A token is saved.</span>
                  <button className="btn btn-secondary" onClick={handleRemoveGithubToken}>Remove token</button>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8, width: '100%', maxWidth: 520 }}>
                  <input
                    className="form-input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="github_pat_..."
                    value={ghTokenInput}
                    onChange={(e) => setGhTokenInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && ghTokenInput.trim() && !ghBusy) handleSaveGithubToken() }}
                    style={{ flex: 1 }}
                  />
                  <button className="btn btn-primary" disabled={ghBusy || !ghTokenInput.trim()} onClick={handleSaveGithubToken}>
                    {ghBusy ? <Loader2 size={14} className="spin" /> : null} Save
                  </button>
                </div>
              )}
              {ghStatus?.hasToken && !ghStatus.encrypted && (
                <div className="form-hint">OS secure storage is unavailable here, so the token is stored unencrypted in the app data folder.</div>
              )}
              {ghMessage && (
                <div className="form-hint" style={{ color: ghMessage.ok ? 'var(--success)' : 'var(--danger)' }}>{ghMessage.text}</div>
              )}
            </div>
          </div>

          {/* Sidebar Layout */}
          <div className="settings-section">
            <div className="settings-section-title"><Terminal /> Sidebar Layout</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Toggle the sidebar mode. Auto-collapse shrinks the sidebar to icons and expands on hover.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className={`launch-mode-btn ${!compactSidebarEnabled ? 'active' : ''}`} onClick={() => setCompactSidebarEnabled(false)}>
                  Full Sidebar (Default)
                </button>
                <button className={`launch-mode-btn ${compactSidebarEnabled ? 'active' : ''}`} onClick={() => setCompactSidebarEnabled(true)}>
                  Auto-Collapse Sidebar
                </button>
              </div>
            </div>
          </div>

          <AppUpdateSection />

          <LaunchSettingsSection />
          <DataSyncSection />
        </>
      )}

      {tab === 'models' && (
        <>
          {/* External Model Folders (with star/main selector) */}
          <div className="settings-section">
            <div className="settings-section-title"><Folder /> External Model Folders</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Add folders outside the app's default models directory. Files inside appear on the Models page.
                Star one folder to make it the <strong>main folder</strong> — all models downloaded through the app
                land there (in their own subfolder, named after the page model). If nothing is starred, the default
                app folder is used. The starred folder is pinned to the top; others are sorted alphabetically.
              </p>
              <ExternalFolderList
                folders={externalModelFolders}
                mainFolder={mainModelFolder}
                onAdd={async () => {
                  const res = await window.api.addExternalModelFolder()
                  if (res.success && res.folders) {
                    setExternalModelFolders(res.folders)
                    if (res.mainFolder !== undefined) setMainModelFolder(res.mainFolder)
                  }
                  return res
                }}
                onRemove={async (folder) => {
                  const res = await window.api.removeExternalModelFolder(folder)
                  setExternalModelFolders(res.folders)
                  return res
                }}
                onSetMain={async (folder) => {
                  const res = await window.api.setMainModelFolder(folder)
                  // Reload main folder state from the source of truth.
                  const mm = await window.api.getMainModelFolder()
                  setMainModelFolder(mm.isDefault ? null : mm.folder)
                  return res
                }}
                onMigrate={(folder) => window.api.migrateModelFolders(folder)}
                addLabel="Add Model Folder"
                emptyText="No external model folders configured. The default app folder is used."
                onAfterChange={refreshModels}
              />
            </div>
          </div>

          {/* KV Cache Checkpoints */}
          <div className="settings-section">
            <div className="settings-section-title"><Database /> KV Cache Checkpoints</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <div className="form-hint">
                The global switch for whether checkpoints are stored at all now lives under Overrides -&gt;
                KV Cache Checkpoints. The settings below (storage mode, folders, cleanup) apply whenever it's on.
              </div>
              {/* Storage mode */}
              <div style={{ width: '100%' }}>
                <div className="settings-row-label">Store checkpoint per each:</div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button
                    className={`launch-mode-btn ${kvCacheCheckpoints.mode === 'model' ? 'active' : ''}`}
                    onClick={async () => {
                      const o = { ...kvCacheCheckpoints, mode: 'model' as const }
                      setKvCacheCheckpoints(o)
                      try { await window.api.setKvCacheCheckpoints(o) } catch {}
                    }}
                  >
                    Model
                  </button>
                  <button
                    className={`launch-mode-btn ${kvCacheCheckpoints.mode === 'model-template' ? 'active' : ''}`}
                    onClick={async () => {
                      const o = { ...kvCacheCheckpoints, mode: 'model-template' as const }
                      setKvCacheCheckpoints(o)
                      try { await window.api.setKvCacheCheckpoints(o) } catch {}
                    }}
                  >
                    Model-Template
                  </button>
                </div>
                <div className="form-hint" style={{ marginTop: 6 }}>
                  {kvCacheCheckpoints.mode === 'model'
                    ? 'Checkpoint per model is recommended if you use all models for general purposes.'
                    : 'Checkpoint per model-template is recommended if you use templates for different purposes, e.g. for specialized agents and multi-agent setups on different ports.'}
                </div>
              </div>

              {/* Checkpoint folders */}
              <div style={{ width: '100%' }}>
                <div className="settings-row-label">Checkpoint Folders</div>
                <div className="settings-row-sub" style={{ marginBottom: 8 }}>
                  By default checkpoints are stored inside the app's own folder. Add a folder on a bigger
                  drive and star it to store checkpoints there instead.
                </div>
                <ExternalFolderList
                  folders={kvCacheCheckpoints.externalFolders}
                  mainFolder={kvCacheCheckpoints.mainFolder}
                  onAdd={async () => {
                    const res = await window.api.addExternalCheckpointFolder()
                    if (res.success && res.folders) setKvCacheCheckpoints({ ...kvCacheCheckpoints, externalFolders: res.folders, mainFolder: res.mainFolder !== undefined ? res.mainFolder : kvCacheCheckpoints.mainFolder })
                    return res
                  }}
                  onRemove={async (folder) => {
                    const res = await window.api.removeExternalCheckpointFolder(folder)
                    setKvCacheCheckpoints({ ...kvCacheCheckpoints, externalFolders: res.folders, mainFolder: res.folders.includes(kvCacheCheckpoints.mainFolder || '') ? kvCacheCheckpoints.mainFolder : null })
                    return res
                  }}
                  onSetMain={async (folder) => {
                    const res = await window.api.setMainCheckpointFolder(folder)
                    setKvCacheCheckpoints({ ...kvCacheCheckpoints, mainFolder: res.mainFolder })
                    return res
                  }}
                  addLabel="Add Checkpoint Folder"
                  emptyText="No external checkpoint folders configured. The default app folder is used."
                />
              </div>

              {/* Redundant checkpoints */}
              {redundantCheckpoints.length > 0 && (
                <div style={{ width: '100%' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                    <div>
                      <div className="settings-row-label" style={{ color: '#d99e00' }}>
                        <AlertCircle size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
                        Redundant Checkpoints detected. Delete?
                      </div>
                      <div className="settings-row-sub">
                        {redundantCheckpoints.length} checkpoint{redundantCheckpoints.length === 1 ? '' : 's'} no longer needed
                        (leftover from a mode switch, a deleted Template, or a Template whose model changed).
                      </div>
                    </div>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={deletingCheckpoints}
                      onClick={async () => {
                        setDeletingCheckpoints(true)
                        try {
                          await window.api.deleteRedundantCheckpoints(redundantCheckpoints.map(c => c.file))
                          await refreshRedundantCheckpoints()
                        } finally {
                          setDeletingCheckpoints(false)
                        }
                      }}
                    >
                      {deletingCheckpoints ? <Loader2 size={13} className="spin" /> : <Trash size={13} />} Confirm
                    </button>
                  </div>
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {redundantCheckpoints.map(c => (
                      <div key={c.file} className="form-hint" style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>{c.modelName}{c.mode === 'model-template' ? ` — ${c.templateName}` : ''}</span>
                        <span style={{ opacity: 0.7 }}>{c.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Auto-delete redundant */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                <div>
                  <div className="settings-row-label">Automatically delete redundant checkpoints</div>
                  <div className="settings-row-sub">Skip the confirmation above and delete redundant checkpoints as soon as they're detected.</div>
                </div>
                <div className="toggle-wrap">
                  <label className="toggle">
                    <input type="checkbox" checked={kvCacheCheckpoints.autoDeleteRedundant} onChange={async (e) => {
                      const o = { ...kvCacheCheckpoints, autoDeleteRedundant: e.target.checked }
                      setKvCacheCheckpoints(o)
                      try { await window.api.setKvCacheCheckpoints(o) } catch {}
                      if (e.target.checked && redundantCheckpoints.length > 0) {
                        try {
                          await window.api.deleteRedundantCheckpoints(redundantCheckpoints.map(c => c.file))
                          await refreshRedundantCheckpoints()
                        } catch {}
                      }
                    }} />
                    <span className="toggle-track"></span><span className="toggle-thumb"></span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {tab === 'engines' && (
        <>
          {/* External Engines Folders */}
          <div className="settings-section">
            <div className="settings-section-title"><Cpu /> External Engines Folders</div>
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Add folders that contain pre-built llama.cpp backends (e.g. a folder where you keep several
                compiled forks). Star one to make it the <strong>main engines folder</strong>: engines
                downloaded through the Engine Tracker land there, under <code>&lt;fork-name&gt;/&lt;version&gt;/</code>.
                Same star/sort mechanics as model folders.
              </p>
              <ExternalFolderList
                folders={externalBackendFolders}
                mainFolder={mainBackendFolder}
                onAdd={async () => {
                  const res = await window.api.addExternalBackendFolder()
                  if (res.success && res.folders) {
                    setExternalBackendFolders(res.folders)
                    if (res.mainFolder !== undefined) setMainBackendFolder(res.mainFolder)
                  }
                  return res
                }}
                onRemove={async (folder) => {
                  const res = await window.api.removeExternalBackendFolder(folder)
                  setExternalBackendFolders(res.folders)
                  return res
                }}
                onSetMain={async (folder) => {
                  const res = await window.api.setMainBackendFolder(folder)
                  const mb = await window.api.getMainBackendFolder()
                  setMainBackendFolder(mb.isDefault ? null : mb.folder)
                  return res
                }}
                addLabel="Add Engines Folder"
                emptyText="No external engines folders configured. The default app folder is used."
                onAfterChange={async () => {
                  const [updated, main] = await Promise.all([window.api.listBackends(), window.api.getMainBackendFolder()])
                  setBackends(updated)
                  setMainBackendFolder(main.isDefault ? null : main.folder)
                }}
              />
            </div>
          </div>

          {/* Installed Backends */}
          <div className="settings-section">
            <div className="settings-section-title"><HardDrive /> Installed Engines</div>
            <EngineAdoptionNotes refreshKey={backends} />
            {backends.length === 0 ? (
              <div className="text-center py-6 text-sm" style={{ color: 'var(--text-muted)' }}>
                No engines installed. Download one from the Engine Tracker below.
              </div>
            ) : (
              <div className="collapsible-section" style={{ width: '100%' }}>
                <button
                  type="button"
                  className="collapsible-toggle"
                  onClick={() => setInstalledOpen(o => !o)}
                  aria-expanded={installedOpen}
                >
                  <Layers size={14} />
                  <span>Engines</span>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>
                    {backends.length} installed
                  </span>
                  <ChevronDown
                    size={14}
                    style={{ marginLeft: 'auto', transform: installedOpen ? 'rotate(180deg)' : 'none', transition: 'transform 180ms' }}
                  />
                </button>
                {installedOpen && (
                  <div className="collapsible-body">
                <div className="flex flex-col gap-2">
                  {backends.map((b) => (
                    <div key={b.id}>
                      <div className="settings-row">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="settings-row-label flex items-center gap-2">
                            <Layers size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.displayName}</span>
                            {engineOf(b) !== 'llama.cpp' && <span className="version-badge">{engineDef(b).label}</span>}
                            {(engineOf(b) === 'llama.cpp'
                              ? activeBackend?.id === b.id
                              : engineGlobals[engineOf(b)]?.backendKey === b.backendKey) && <span className="version-badge active-version">Active</span>}
                            {!b.hasCommands && <span className="version-badge">Fallback Schema</span>}
                            {b.external && <span className="version-badge">External</span>}
                          </div>
                          <div className="settings-row-sub mono" style={{ wordBreak: 'break-all' }}>
                            {b.exe ? `${b.path}${b.path.endsWith('/') || b.path.endsWith('\\') ? '' : '/'}${b.exe}` : 'No executable found'}
                          </div>
                        </div>
                        <div className="flex gap-2" style={{ flexShrink: 0 }}>
                          <button
                            className={`btn btn-sm ${b.tracked ? 'btn-primary' : 'btn-secondary'}`}
                            onClick={() => handleToggleTracked(b)}
                            title={b.tracked
                              ? 'Tracked: installed by XLM Studio and kept up to date by the Engine Tracker. Click to manage it by hand: it is never deleted automatically, and an update installs a new version beside it.'
                              : 'Manual: placed here by hand or taken out of the tracker. Click to track it: the Engine Tracker will update it. A tracked copy that already exists replaces an unmodified one; a modified one is left alone.'}
                          >
                            {b.tracked ? 'Tracked' : 'Manual'}
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleSwitchBackend(b.id)}
                            disabled={engineOf(b) === 'llama.cpp' ? activeBackend?.id === b.id : engineGlobals[engineOf(b)]?.backendKey === b.backendKey}
                          >
                            Set Active
                          </button>
                          <button
                            className={`btn btn-ghost btn-sm flex items-center gap-1 ${expandedEditor === b.id ? 'btn-primary' : ''}`}
                            onClick={() => setExpandedEditor(expandedEditor === b.id ? null : b.id)}
                            title="Edit commands.json for this backend fork"
                          >
                            <Terminal size={13} />
                            <ChevronDown size={12} style={{ transform: expandedEditor === b.id ? 'rotate(180deg)' : 'none', transition: 'transform 180ms' }} />
                          </button>
                          <button
                            className="btn btn-ghost btn-icon text-danger"
                            onClick={() => handleDeleteBackend(b.id)}
                            title="Delete backend version"
                          >
                            <Trash size={14} />
                          </button>
                        </div>
                      </div>
                      {expandedEditor === b.id && (
                        <div className="ce-panel">
                          <CommandsEditor backendKey={b.backendKey} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Engine Tracker */}
          <div className="settings-section">
            <div className="settings-section-title"><Download /> Engine Tracker</div>

            <CollapsibleGroup icon={<SettingsIcon size={14} />} title="Settings">
            <div className="settings-row">
              <div>
                <div className="settings-row-label">Install method</div>
                <div className="settings-row-sub">
                  Each engine has its own method, switched with the download or hammer button beside its GitHub link; the button turns blue when the other method already has a build installed. Download Binary installs the prebuilt release assets. Build from Source clones the repository and compiles it on this machine, which needs git, CMake and a C++ compiler (plus the CUDA, Vulkan or ROCm SDK for that backend); missing ones are installed for you through winget, Homebrew or your Linux package manager. It applies to llama.cpp-style engines; Strata is always installed with git.
                </div>
              </div>
            </div>

            {anySourceMode && (
              <div className="settings-row">
                <div>
                  <div className="settings-row-label">Keep build tools up to date</div>
                  <div className="settings-row-sub">
                    Before you build, updates git, CMake, the compiler and the Vulkan SDK through the system package manager, the ROCm SDK from AMD, and the CUDA toolkit from NVIDIA (when the app installed it), when a newer version is available. Missing tools are offered for install when you press Build. Updates may ask for administrator permission, so they never run in the background.
                  </div>
                </div>
                <div className="toggle-wrap">
                  <label className="toggle">
                    <input type="checkbox" checked={engineSettings?.autoUpdateBuildTools !== false} onChange={async (e) => {
                      await window.api.setAutoUpdateBuildTools(e.target.checked)
                      refreshEngineSettings()
                    }} />
                    <span className="toggle-track"></span><span className="toggle-thumb"></span>
                  </label>
                </div>
              </div>
            )}

            {anySourceMode && (
              <div className="settings-row">
                <div>
                  <div className="settings-row-label">Add build tools to PATH</div>
                  <div className="settings-row-sub">
                    Adds the ROCm SDK the app installs to your user PATH and sets HIP_PATH, so other terminals and programs find it too. Without this, only the app's builds see it. Takes effect in new terminals (on Linux, after signing in again).
                  </div>
                </div>
                <div className="toggle-wrap">
                  <label className="toggle">
                    <input type="checkbox" checked={engineSettings?.buildToolsOnPath === true} onChange={async (e) => {
                      const res = await window.api.setBuildToolsOnPath(e.target.checked)
                      if (!res.success) alert(res.error || 'The PATH could not be changed.')
                      refreshEngineSettings()
                    }} />
                    <span className="toggle-track"></span><span className="toggle-thumb"></span>
                  </label>
                </div>
              </div>
            )}

            {anySourceMode && (
              <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <div className="settings-row-label">ROCm SDK for AMD GPUs</div>
                  <div className="settings-row-sub">
                    A ROCm build needs AMD's SDK for your GPU family, kept in the engines folder (no administrator rights; the system PATH is left alone unless Add build tools to PATH is on). Tarball downloads and unpacks AMD's archive: self-contained, no Python needed. pip installs AMD's Python wheels into a virtual environment (needs Python 3.11 to 3.14). If one gives you trouble, switch to the other; the SDK of the other kind is replaced.
                  </div>
                </div>
                <SegmentedToggle<'tarball' | 'pip'>
                  options={[{ value: 'tarball', label: 'Tarball' }, { value: 'pip', label: 'pip (wheels)' }]}
                  value={engineSettings?.rocmSource ?? 'tarball'}
                  onChange={async (v) => { await window.api.setRocmSource(v); refreshEngineSettings() }}
                />
                {(engineSettings?.rocmSource ?? 'tarball') === 'tarball' && (
                  <>
                    <div className="settings-row-sub">
                      Stable uses AMD's release; Nightly uses the daily TheRock builds, which are newer but unfinished. If a GPU has no stable build, the nightly one is used. (pip always uses AMD's stable index.)
                    </div>
                    <SegmentedToggle<'stable' | 'nightly'>
                      options={[{ value: 'stable', label: 'Stable' }, { value: 'nightly', label: 'Nightly' }]}
                      value={engineSettings?.rocmChannel ?? 'stable'}
                      onChange={async (v) => { await window.api.setRocmChannel(v); refreshEngineSettings() }}
                    />
                  </>
                )}
              </div>
            )}

            <div className="settings-row">
              <div>
                <div className="settings-row-label">Update tracked engines automatically</div>
                <div className="settings-row-sub">
                  After the check at startup, installs the new release of every engine you already have (llama.cpp builds are re-downloaded, or rebuilt for engines set to Build from Source, and Strata is updated with git). An engine with a running model is skipped.
                </div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle">
                  <input type="checkbox" checked={!!engineSettings?.autoUpdateTrackedEngines} onChange={async (e) => {
                    await window.api.setAutoUpdateTrackedEngines(e.target.checked)
                    refreshEngineSettings()
                  }} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div>
                <div className="settings-row-label">Delete engine files when an engine is removed from the tracker</div>
                <div className="settings-row-sub">
                  Removing an engine from the Engine Tracker also deletes the builds and clones XLM Studio installed for it. Engines you placed in the engines folder yourself are never deleted this way.
                </div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle" style={{ opacity: 1 }}>
                  <input type="checkbox" checked={!!engineSettings?.engineCleanup?.removeFilesWithTracker} disabled={false} onChange={async (e) => {
                    await window.api.setEngineCleanup({ removeFilesWithTracker: e.target.checked })
                    refreshEngineSettings()
                  }} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div>
                <div className="settings-row-label">Keep engine versions that Templates are pinned to</div>
                <div className="settings-row-sub">
                  When an engine updates, an older version that a Template is pinned to is kept, and shows as <code>old-</code> in the version lists. It is deleted after that Template is pinned to the latest version (the one from the Engine Tracker).
                </div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle" style={{ opacity: 1 }}>
                  <input type="checkbox" checked={!!engineSettings?.engineCleanup?.keepPinnedVersions} disabled={false} onChange={async (e) => {
                    await window.api.setEngineCleanup({ keepPinnedVersions: e.target.checked })
                    refreshEngineSettings()
                  }} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div>
                <div className="settings-row-label">Keep those versions for manual cleanup</div>
                <div className="settings-row-sub">
                  An older version kept for a Template stays after no Template uses it, until you delete it yourself. Turning this off deletes them the usual way. Needs the switch above.
                </div>
              </div>
              <div className="toggle-wrap">
                <label className="toggle" style={{ opacity: engineSettings?.engineCleanup?.keepPinnedVersions ? 1 : 0.5 }}>
                  <input type="checkbox" checked={!!engineSettings?.engineCleanup?.keepForManualCleanup} disabled={!engineSettings?.engineCleanup?.keepPinnedVersions} onChange={async (e) => {
                    await window.api.setEngineCleanup({ keepForManualCleanup: e.target.checked })
                    refreshEngineSettings()
                  }} />
                  <span className="toggle-track"></span><span className="toggle-thumb"></span>
                </label>
              </div>
            </div>
            </CollapsibleGroup>

            {/* Add custom backend from link */}
            <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Track additional engines and forks by their GitHub repository (llama.cpp builds, or a Strata clone: the engine is detected from the repository). Paste a link like
                <code> https://github.com/owner/repo </code> or <code>owner/repo</code>. A link to another branch
                (<code>.../tree/branch</code> or <code>owner/repo@branch</code>) tracks that branch as its own entry inside the same repo block. Backends are
                organised under <code>&lt;fork-name&gt;/&lt;version&gt;/</code> and a resilient search
                locates the <code>llama-server</code> binary — even when it's nested deep in <code>build/bin/</code>.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="form-input"
                  style={{ flex: 1 }}
                  type="text"
                  placeholder="https://github.com/owner/repo  or  owner/repo@branch"
                  value={customBackendLink}
                  onChange={e => setCustomBackendLink(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleAddTrackedBackend() }}
                />
                <SelectMenu
                  variant="field"
                  style={{ width: 170, flexShrink: 0 }}
                  value={customEngine}
                  onChange={v => setCustomEngine(v as '' | EngineId)}
                  title="Engine of this repository"
                  options={[{ value: '', label: 'Detect engine' }, ...(Object.keys(ENGINES).filter(id => ENGINES[id].install !== 'local') as EngineId[]).map(id => ({ value: id, label: ENGINES[id].label }))]}
                />
                <button className="btn btn-primary" onClick={handleAddTrackedBackend} disabled={!customBackendLink.trim()}>
                  <Plus size={14} /> Add engine from link
                </button>
              </div>
              {customBackendErr && (
                <div className="hub-error"><AlertCircle size={14} />{customBackendErr}</div>
              )}
            </div>

            {/* Tracked backends list */}
            <div style={{ marginTop: 16 }}>
              {trackerGroups.map(group => {
                const multi = group.length > 1
                const lead = group[0]
                const groupName = group.find(t => !t.branch)?.name ?? lead.repo.split('/').pop()
                return (
                  <div key={lead.repo.toLowerCase()} className="tracker-card" {...trackerDrag.card(groupKey(group))}>
                    <div className="tracker-card-header">
                      <span {...trackerDrag.grip(groupKey(group))}><GripVertical size={14} /></span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="tracker-name">
                          {groupName}
                          {!multi && lead.branch && <span className="version-badge" style={{ marginLeft: 8 }}><GitBranch size={10} style={{ display: 'inline', marginRight: 3 }} />{lead.branch}</span>}
                          {lead.isDefault && <span className="tracker-default-tag">built-in</span>}
                        </div>
                        <div className="tracker-repo">
                          <Link2 size={11} style={{ display: 'inline', marginRight: 4 }} />
                          {lead.repo}
                        </div>
                      </div>
                      {!multi && <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>{renderEntryButtons(lead)}</div>}
                    </div>
                    {group.map(t => (
                      <div key={t.id} className={multi ? 'tracker-branch' : undefined}>
                        {multi && (
                          <div className="tracker-branch-header">
                            <GitBranch size={12} />
                            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.branch ?? 'default branch'}</span>
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>{renderEntryButtons(t)}</div>
                          </div>
                        )}
                        {renderTrackerEntry(t)}
                      </div>
                    ))}
                  </div>
                )
              })}
            </div>

            {/* Global check for updates button — single action for all tracked backends */}
            <div className="mt-4 pt-4 border-t flex flex-col gap-2">
              <button
                className="btn btn-secondary w-full justify-center"
                onClick={handleCheckAllBackends}
                disabled={checkingAllBackends}
              >
                <RefreshCw size={14} className={checkingAllBackends ? 'spin' : ''} />
                {checkingAllBackends ? 'Checking all engines...' : 'Check for updates (all engines)'}
              </button>
              {anyUpdatesDetected && (
                <button
                  className="btn btn-primary w-full justify-center"
                  onClick={handleUpdateAll}
                >
                  <Download size={14} />
                  Update all
                </button>
              )}
            </div>
          </div>

          <EngineCardsSection />

          {/* Strata */}
          {trackedBackends.some(t => engineOf(t) === 'strata') && engineSettings && (
            <div className="settings-section">
              <div className="settings-section-title"><Database /> Strata</div>
              <div className="settings-row">
                <div>
                  <div className="settings-row-label">Update before launch</div>
                  <div className="settings-row-sub">
                    Runs git fetch and fast-forwards the clone before each Strata launch. A failed update never blocks the launch. Independent of the tracker's automatic update.
                  </div>
                </div>
                <div className="toggle-wrap">
                  <label className="toggle">
                    <input type="checkbox" checked={engineSettings.strata.pullBeforeLaunch} onChange={async (e) => {
                      await window.api.setStrataSettings({ pullBeforeLaunch: e.target.checked })
                      refreshEngineSettings()
                    }} />
                    <span className="toggle-track"></span><span className="toggle-thumb"></span>
                  </label>
                </div>
              </div>
              <div className="settings-row" style={{ borderBottom: 'none', flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
                <div>
                  <div className="settings-row-label">Data folder</div>
                  <div className="settings-row-sub">
                    Where Strata keeps the prepared model and the MTP layer. Global shares one folder with every Strata install on this PC. Isolated keeps a private folder and a private Strata settings file for XLM-Studio only.
                  </div>
                </div>
                <SegmentedToggle
                  options={[{ value: 'global', label: 'Global' }, { value: 'isolated', label: 'Isolated' }]}
                  value={engineSettings.strata.data.mode}
                  onChange={async (v) => {
                    await window.api.setStrataSettings({ data: { mode: v as 'global' | 'isolated' } })
                    refreshEngineSettings()
                  }}
                />
                <div className="settings-row-sub mono" style={{ wordBreak: 'break-all' }}>{engineSettings.strataDataDir}</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn btn-secondary btn-sm" onClick={async () => {
                    const picked = await window.api.pickStrataDataFolder()
                    if (!picked) return
                    await window.api.setStrataSettings({ data: engineSettings.strata.data.mode === 'isolated' ? { isolatedDir: picked } : { dataDir: picked } })
                    refreshEngineSettings()
                  }}>Choose folder...</button>
                  <button className="btn btn-ghost btn-sm" onClick={async () => {
                    await window.api.setStrataSettings({ data: engineSettings.strata.data.mode === 'isolated' ? { isolatedDir: null } : { dataDir: null } })
                    refreshEngineSettings()
                  }}>Use default</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => window.api.openFolder(engineSettings.strataDataDir)}>Open folder</button>
                </div>
                {engineSettings.strata.data.mode === 'global' && engineSettings.strataRememberedDataDir && engineSettings.strataRememberedDataDir !== engineSettings.strataDataDir && (
                  <div style={{ fontSize: 11, color: 'var(--warning)', lineHeight: 1.5 }}>
                    Another Strata install on this PC uses <span className="mono">{engineSettings.strataRememberedDataDir}</span>. Launching with the folder above makes Strata move that data here when both are on the same drive. On a different drive it is left where it is and the model is prepared again.{' '}
                    <button className="btn btn-ghost btn-sm" onClick={async () => {
                      await window.api.setStrataSettings({ data: { dataDir: engineSettings.strataRememberedDataDir } })
                      refreshEngineSettings()
                    }}>Use that folder</button>
                  </div>
                )}
                <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  Changing the folder does not move existing files. Strata only moves data between folders on the same drive.
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'harnesses' && <HarnessManagerSection />}
      {tab === 'mcp' && <McpSettingsSection />}
    </div>
  )
}
