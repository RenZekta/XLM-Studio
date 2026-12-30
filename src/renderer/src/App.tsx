import React, { Activity, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from './store/useStore'
import { reconcileTemplatesFromDisk, templateReadToken } from './utils/templateSync'
import Titlebar from './components/Titlebar'
import Sidebar from './components/Sidebar'
import BenchmarkPanel from './components/BenchmarkPanel'
import CardsView from './components/CardsView'
import SettingsView from './components/SettingsView'
import HuggingFaceView from './components/HuggingFaceView'
import ModelsView from './components/ModelsView'
import BoardView from './components/BoardView'
import AboutView from './components/AboutView'
import LogsView from './components/LogsView'
import OverridesView from './components/OverridesView'
import MonitoringView from './components/MonitoringView'
import CreateModal from './components/CreateModal'
import UpdateBanner from './components/UpdateBanner'
import ChatWindow from './components/ChatWindow'
import MetadataExtractionToast from './components/MetadataExtractionToast'
import ProxyNotice from './components/ProxyNotice'
import QueueBanner from './components/QueueBanner'
import { phrases } from './utils/phrases'
import { useTheme } from './hooks/useTheme'
import type { Template, ChatTemplateContext } from '../../shared/types'
import { engineOf, setGpuScores } from '../../shared/engines'
import { restoreGlobalBackend } from './utils/engineBackends'
import { loadEngineCards } from './utils/engineCards'

export default function App() {
  const searchParams = new URLSearchParams(window.location.search)
  const chatUrl = searchParams.get('chat_url')
  let chatTemplate: ChatTemplateContext | undefined
  try {
    const raw = searchParams.get('template')
    chatTemplate = raw ? JSON.parse(raw) as ChatTemplateContext : undefined
  } catch { /* an invalid context only loses the routing hint */ }

  if (chatUrl) {
    return <ChatWindow url={chatUrl} template={chatTemplate} />
  }

  // Initialise theme system (system / dark / light), default = system, fallback = dark.
  useTheme()

  const [loading, setLoading] = React.useState(true)
  const [phraseIndex, setPhraseIndex] = React.useState(0)

  React.useEffect(() => {
    const timer = setTimeout(() => setLoading(false), 2000)
    const interval = setInterval(() => {
      setPhraseIndex((prev) => (prev + 1) % phrases.length)
    }, 500)
    window.api?.getVersion?.().then((v) => console.log('XLM Studio version:', v)).catch(() => {})
    return () => { clearTimeout(timer); clearInterval(interval) }
  }, [])

  const {
    view, showCreateModal,
    setBackends, setEngineGlobals, setModels, switchBackend, setCommandsSchema,
    setCards, setPaths, setReleaseInfo, setCheckingUpdate,
    upsertModelDownload, removeModelDownload,
    setExternalModelFolders, setExternalBackendFolders,
    setMainModelFolder, setMainBackendFolder,
    setTrackedBackends, setCpuInfo,
    setVramInfo, setSystemRam, setModelDefaults, setBaseUrlOverride, setSamplingPresets,
    setKvCacheCheckpoints,
    setTrackerResult,
    setGgufMetadataBulk, setGgufMetadata, setMetadataExtraction, clearMetadataExtraction
  } = useStore()

  // The Harnesses page opens with what it shows already read: the look for installed harnesses runs
  // here, in the background, at launch and again whenever the main process says they changed.
  useEffect(() => {
    let newest = 0
    const load = async () => {
      const mine = ++newest
      try {
        const next = await window.api.getHarnessState()
        if (mine === newest) useStore.getState().setHarnessState(next)
      } catch { /* main process not ready; the page asks again when opened */ }
    }
    void load()
    window.api.onHarnessesChanged(() => { void load() })
  }, [])

  useEffect(() => {
    async function init() {
      try {
        await loadEngineCards().catch(() => {})
        const [paths, backendsData, modelsData, extModelFolders, extBackendFolders, tracked] = await Promise.all([
          window.api.getPaths(),
          window.api.listBackends(),
          window.api.listModels(),
          window.api.listExternalModelFolders(),
          window.api.listExternalBackendFolders(),
          window.api.listTrackedBackends()
        ])
        setPaths(paths)
        setBackends(backendsData)
        setModels(modelsData)
        // Bulk-load the GGUF metadata cache so metadata is instantly
        // available for every detected model. Models missing from it are
        // extracted by the main process as part of listModels.
        try {
          const cache = await window.api?.getMetadataCache?.()
          if (cache && typeof cache === 'object') setGgufMetadataBulk(cache)
        } catch {}
        setExternalModelFolders(extModelFolders)
        setExternalBackendFolders(extBackendFolders)
        setTrackedBackends(tracked)
        // Update checks are broadcast once at startup; a renderer mounting later (a web
        // browser signed in after that) reads the results the main process already has.
        try {
          for (const r of await window.api?.getTrackerResults?.() ?? []) setTrackerResult(r)
        } catch {}
        // Resolve which folder is currently starred.
        try {
          const mm = await window.api.getMainModelFolder()
          setMainModelFolder(mm.isDefault ? null : mm.folder)
        } catch {}
        try {
          const mb = await window.api.getMainBackendFolder()
          setMainBackendFolder(mb.isDefault ? null : mb.folder)
        } catch {}
        try { setEngineGlobals(await window.api.getGlobalEngineBackends()) } catch {}
        // Other engines are installed alongside llama.cpp builds, but the
        // sidebar's active backend (and the schema it drives) is llama.cpp's.
        const llamaBackends = backendsData.filter(b => engineOf(b) === 'llama.cpp')
        if (llamaBackends.length > 0) {
          let initialBackend = llamaBackends[0]
          try {
            const persisted = await window.api.getGlobalBackend()
            // Match on repo, type and version (the same fork+version can exist
            // under several type folders at once, e.g. vulkan AND rocm builds
            // of one release, so type must be part of the identity); when the
            // selected build is gone, as after every update, follow the
            // selection to the newest build of the same repo and type.
            const match = restoreGlobalBackend(persisted, llamaBackends)
            if (match) initialBackend = match
          } catch {}
          // Keep settings.globalBackend in sync even when nothing was
          // persisted yet (fresh install, or the persisted backend is gone)
          // — otherwise the MCP layer's own backend resolution never learns
          // what the renderer is actually using until the user happens to
          // click "Set Active" explicitly, and falls back to a generic
          // "newest llama.cpp" guess that can silently pick the wrong fork
          // (see Sidebar.tsx/SettingsView.tsx's switchBackend for the other
          // half of this sync).
          window.api.setGlobalBackend({ backendKey: initialBackend.backendKey, backendVersion: initialBackend.name, backendType: initialBackend.backendType ?? null }).catch(() => {})
          await switchBackend(initialBackend)
        } else {
          const cmds = await window.api.getCommands('')
          if (cmds) setCommandsSchema(cmds)
        }
        const templates = await window.api.listTemplates()
        setCards(
          (templates as Template[]).map((t) => ({
            template: t,
            status: 'idle',
            expanded: false
          }))
        )
        // A Main Template autostarted at launch (or an MCP-triggered start) can
        // broadcast model-started before this window existed or subscribed, so
        // the event alone is not enough: mark the cards the processes are
        // already running for.
        try {
          for (const r of await window.api.getRunningTemplates()) {
            useStore.getState().setCardStatus(r.id, 'running', r.pid, r.port)
            if (r.ready) useStore.getState().setCardReady(r.id)
          }
        } catch {}
        useStore.getState().setTemplateFolders(await window.api.listTemplateFolders())
      } catch (e) {
        console.error('Init error:', e)
      }
      try { setGpuScores(await window.api.getGpuScores()) } catch {}
      // Load CPU info for thread slider bounds + recommended defaults.
      try { setCpuInfo(await window.api?.getCpuInfo?.()) } catch {}
      // Load VRAM + system RAM for the budgeting algorithm.
      try { setVramInfo(await window.api?.getVramInfo?.()) } catch {}
      try { setSystemRam(await window.api?.getSystemRam?.()) } catch {}
      // Load model defaults + base URL override + sampling presets (features 18/24/28).
      try { setModelDefaults(await window.api?.getModelDefaults?.()) } catch {}
      try { setBaseUrlOverride(await window.api?.getBaseUrlOverride?.()) } catch {}
      try { setKvCacheCheckpoints(await window.api?.getKvCacheCheckpoints?.()) } catch {}
      try { useStore.getState().setEngineOverrides(await window.api.getEngineOverrides()) } catch {}
      try { setSamplingPresets(await window.api?.listSamplingPresets?.()) } catch {}
      checkUpdates()
    }
    init()

    // Listen for silent backend check results broadcast on startup.
    try {
      window.api?.onBackendsCheckedSilent?.((data: any) => {
        if (data?.results) {
          for (const r of data.results) setTrackerResult(r)
        }
      })
    } catch {}

    try {
      window.api?.onEngineUpdateState?.((d) => useStore.getState().setEngineUpdating(d.trackedId, d.busy))
    } catch {}

    // Reconcile the Templates list whenever the main process writes a
    // template outside of this window's own action — in particular
    // MCP/skill-triggered template-create/-duplicate/-edit, which write
    // straight to disk with no renderer round-trip, so without this the new
    // or edited Template stayed invisible until the app was restarted.
    // Merges by id rather than replacing `cards` wholesale, so a currently
    // running card's live status/expanded/tempPort survive the refresh.
    try {
      window.api?.onEngineCardsChanged?.(async () => {
        try {
          await loadEngineCards()
          useStore.getState().setBackends(await window.api.listBackends())
        } catch {}
      })
    } catch {}
    try {
      window.api?.onEngineOverridesChanged?.(all => useStore.getState().setEngineOverrides(all))
    } catch {}
    try {
      window.api?.onTemplatesChanged?.(async () => {
        try {
          const readToken = templateReadToken()
          reconcileTemplatesFromDisk(await window.api.listTemplates() as Template[], readToken)
        } catch {}
      })
    } catch {}

    window.api.onModelError((data) => {
      useStore.getState().setCardStatus(data.id, 'error')
      alert(`Model execution error:\n\n${data.error}`)
    })
    window.api.onModelExited((data) => {
      const s = useStore.getState()
      const card = s.cards.find(c => c.template.id === data.id)
      if (card && card.status === 'running') s.setCardStatus(data.id, 'idle')
    })
    // A model can be started by something other than this window's own
    // Start button — MCP/skill-triggered template-action/switch-template
    // calls straight into the main process with no renderer round-trip —
    // so without this, a card kept showing "idle" (Start enabled) for a
    // Template that was actually already running, and clicking Start then
    // failed with "Already running".
    window.api?.onModelReady?.(data => useStore.getState().setCardReady(data.id))
    window.api?.onModelStarted?.((data) => {
      const s = useStore.getState()
      const card = s.cards.find(c => c.template.id === data.id)
      if (card && card.status !== 'running') s.setCardStatus(data.id, 'running', data.pid, data.port)
    })

    // Refresh the backends list when the main process reports a change
    // (e.g. after auto-cleanup of outdated backend versions on update).
    try {
      window.api?.onBackendsChanged?.(async () => {
        const updated = await window.api.listBackends()
        useStore.getState().setBackends(updated)
      })
    } catch {}

    // Metadata extraction lifecycle — show "extracting…" notification
    // and populate the store when the main process finishes caching.
    try {
      window.api?.onMetadataExtracting?.((data) => {
        if (data.status === 'extracting') {
          setMetadataExtraction(data.modelPath, data.name, 'extracting')
        } else {
          // done/error → clear the notification (the store auto-clears on
          // done/error, but we call it to be explicit).
          clearMetadataExtraction(data.modelPath)
        }
      })
    } catch {}
    try {
      window.api?.onGgufMetadataUpdated?.((data) => {
        setGgufMetadata(data.modelPath, data.meta)
      })
    } catch {}

    // Register the server-log listener ONCE here at the App
    // root (not inside LogsView, which used to only listen while mounted —
    // losing every log line that arrived while the user was on another tab).
    // appendLog writes into the global store, so logs now persist for the
    // life of the app regardless of which view is active.
    //
    // Every line is its own IPC message, and an engine build can print
    // hundreds in a burst. Applying each as a separate store update re-renders
    // every store subscriber and the whole Logs list per line, so the view
    // falls far behind the engine. Collect what arrives and apply it as one
    // update every 50ms: nothing is dropped or held back beyond that.
    try {
      let pendingLogs: any[] = []
      let flushTimer: ReturnType<typeof setTimeout> | null = null
      const flushLogs = () => {
        flushTimer = null
        const batch = pendingLogs
        pendingLogs = []
        useStore.getState().appendLogs(batch)
      }
      window.api?.onServerLog?.((data) => {
        pendingLogs.push(data)
        if (!flushTimer) flushTimer = setTimeout(flushLogs, 50)
      })
    } catch {}

    // Poll Free VRAM + Free RAM every 10s so the VRAM banner + the
    // Automatic Context Fill calculator always use the freshest memory data.
    // Without this, memory figures would be stale from the single init fetch.
    const memPoll = setInterval(async () => {
      try { setVramInfo(await window.api?.getVramInfo?.()) } catch {}
      try { setSystemRam(await window.api?.getSystemRam?.()) } catch {}
    }, 10000)
    return () => clearInterval(memPoll)
  }, [])

  useEffect(() => {
    window.api.onModelDownloadProgress(async (data: any) => {
      upsertModelDownload(data)
      if (data.phase === 'done') {
        const models = await window.api.listModels()
        useStore.getState().setModels(models)
        setTimeout(() => removeModelDownload(data.id), 5000)
      }
    })
    window.api.listModelDownloads().then(list => {
      list.forEach((dl: any) => upsertModelDownload(dl))
    })
    return () => window.api.removeModelDownloadListener()
  }, [])

  useEffect(() => {
    window.api.onDownloadProgress((data) => {
      const key = `${data.trackedId || 'llama-cpp'}::${data.assetName || ''}`
      // 'done' is the main process saying this download is over (finished,
      // failed or cancelled): drop its entry instead of keeping the last phase.
      useStore.getState().setDownloadProgress(key, data.phase === 'done' ? null : { percent: data.percent, phase: data.phase, queuePosition: data.queuePosition })
    })
    return () => window.api.removeDownloadListener()
  }, [])

  async function checkUpdates() {
    setCheckingUpdate(true)
    try {
      const info = await window.api.checkUpdates()
      setReleaseInfo(info)
    } finally {
      setCheckingUpdate(false)
    }
  }

  // '.content' is one shared scroll container reused by every view, so
  // switching views would carry one view's scroll position over to the next
  // (or clamp it to the shorter content). Remember each view's position, in
  // memory for the life of the window, and put it back when the view is shown
  // again.
  const contentRef = useRef<HTMLElement>(null)
  const scrollTops = useRef<Record<string, number>>({})
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = scrollTops.current[view] ?? 0
  }, [view])
  function handleContentScroll() {
    if (contentRef.current) scrollTops.current[view] = contentRef.current.scrollTop
  }

  // Views are kept alive once opened, like Templates, so what the user was
  // doing in one (a search, a selection, an open section, typed text) is
  // still there when they come back. A view is first built when it is first
  // opened, not at startup. A hidden one keeps its state and DOM but its
  // effects are paused and its updates are deferred; they run again when it
  // is shown, so a view that loads its data on opening refreshes then.
  const [openedViews, setOpenedViews] = useState<string[]>([view])
  if (!openedViews.includes(view)) setOpenedViews([...openedViews, view])

  const otherViews: { id: string; element: React.ReactNode }[] = [
    { id: 'hub', element: <HuggingFaceView /> },
    { id: 'settings', element: <SettingsView /> },
    { id: 'models', element: <ModelsView /> },
    { id: 'logs', element: <LogsView /> },
    { id: 'board', element: <BoardView /> },
    { id: 'monitoring', element: <MonitoringView /> },
    { id: 'overrides', element: <OverridesView /> },
    { id: 'about', element: <AboutView /> }
  ]

  if (loading) {
    return (
      <div style={{
        position: 'fixed', inset: 0, background: 'var(--bg)', zIndex: 9999,
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        color: 'var(--text)'
      }}>
        <style dangerouslySetInnerHTML={{ __html: `
          @keyframes pixelateSplashIn {
            0% { opacity: 0; transform: scale(0.5); filter: blur(12px) contrast(200%); }
            40% { opacity: 0.5; transform: scale(0.75); filter: blur(6px) contrast(150%); }
            75% { opacity: 0.85; transform: scale(0.9); filter: blur(2px) contrast(120%); }
            100% { opacity: 1; transform: scale(1); filter: blur(0) contrast(100%); }
          }
        `}} />
        <img
          src="./icon.png"
          alt="XLM Studio Icon"
          style={{
            width: 96, height: 96, marginBottom: 24,
            animation: 'pixelateSplashIn 1.5s steps(8) forwards'
          }}
          draggable={false}
        />
        <h2 style={{ fontSize: 18, fontWeight: 600, letterSpacing: '0.5px', minHeight: 28 }}>
          {phrases[phraseIndex]}
        </h2>
      </div>
    )
  }

  return (
    <div className="app">
      <Titlebar />
      <UpdateBanner />
      <div className="main-layout">
        <Sidebar />
        <main className="content" ref={contentRef} onScroll={handleContentScroll}>
          {/* Every view stays mounted behind the others instead of being torn
              down on navigation, so its own scroll position and state (each
              expanded template's scroll position, a Hub search, a Logs filter,
              ...) survive a trip to another view and back. */}
          <div style={{ display: view === 'cards' ? 'contents' : 'none' }}>
            <CardsView />
          </div>
          {otherViews.filter(v => openedViews.includes(v.id)).map(v => (
            <Activity key={v.id} mode={view === v.id ? 'visible' : 'hidden'}>
              {v.element}
            </Activity>
          ))}
        </main>
        <BenchmarkPanel />
      </div>
      {showCreateModal && <CreateModal />}
      <MetadataExtractionToast />
      <ProxyNotice />
      <QueueBanner />
    </div>
  )
}
