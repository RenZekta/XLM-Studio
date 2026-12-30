import React from 'react'
import { useStore } from '../store/useStore'
import { LayoutGrid, Settings, FolderOpen, HardDrive, Search, Database, Terminal, SlidersHorizontal, Activity, MessageSquare } from 'lucide-react'
import { StarIcon as StarShape } from '../utils/format'
import type { BackendVersion } from '../../../shared/types'
import { backendTypeGroupLabel } from '../../../shared/backendType'
import DownloadsMenu from './DownloadsMenu'
import SelectMenu from './SelectMenu'
import { engineOf, ENGINES, ENGINE_IDS, type EngineId } from '../../../shared/engines'
import { backendsOfEngine, globalBackendOf } from '../utils/engineBackends'

export default function Sidebar() {
  const { view, setView, backends: allBackends, activeBackend, switchBackend: storeSwitchBackend, paths, compactSidebarEnabled,
          mainModelFolder, mainBackendFolder, engineGlobals, setEngineGlobals } = useStore()
  // This section is llama.cpp's: backends are grouped by GPU backend type
  // and one build is the global selection. Other engines get their own
  // section further down, each with an independent selection.
  const backends = React.useMemo(() => allBackends.filter(b => engineOf(b) === 'llama.cpp'), [allBackends])

  // Distinct, detected-only backend-type groups (see backendTypeGroupLabel)
  // -- e.g. if the user only has Vulkan and ROCm builds installed, this is
  // exactly ["ROCm", "Vulkan"], never CUDA or Metal, so the switch below
  // never offers a type the user doesn't actually have.
  const backendGroups = React.useMemo(() => {
    const set = new Set<string>()
    for (const b of backends) set.add(backendTypeGroupLabel(b.backendType))
    return Array.from(set).sort()
  }, [backends])
  const [backendTypeFilter, setBackendTypeFilter] = React.useState<string | null>(null)
  // Tracks the last activeBackend.id this switch synced to, so it can tell
  // "activeBackend just changed identity" (app launch restoring the last-used
  // backend, or the user picking a different one elsewhere) apart from
  // "activeBackend's object reference changed but it's still the same
  // backend" (an unrelated store update). activeBackend starts out `null`
  // for a brief moment while it's being restored from disk on launch, so a
  // plain "only set a default once" effect would lock in a throwaway
  // alphabetical-first guess before the real restored backend ever loads —
  // this re-syncs every time the id itself actually changes, including that
  // very first null -> real-id transition, instead of only when the current
  // selection becomes invalid.
  const lastSyncedBackendIdRef = React.useRef<string | null | undefined>(undefined)
  React.useEffect(() => {
    if (backendGroups.length === 0) return
    const activeId = activeBackend?.id ?? null
    if (lastSyncedBackendIdRef.current !== activeId) {
      lastSyncedBackendIdRef.current = activeId
      if (activeBackend) {
        setBackendTypeFilter(backendTypeGroupLabel(activeBackend.backendType))
        return
      }
      // No active backend (yet, or at all) -- fall through to the general
      // validity check below for a best-effort placeholder.
    }
    setBackendTypeFilter(prev => (prev && backendGroups.includes(prev)) ? prev : backendGroups[0])
  }, [backendGroups, activeBackend])
  const visibleBackends = backendGroups.length > 1 && backendTypeFilter
    ? backends.filter(b => backendTypeGroupLabel(b.backendType) === backendTypeFilter)
    : backends

  // Takes the BackendVersion object directly rather than looking it up by
  // name/id -- the caller already has the exact entry from `backends`, and a
  // name-based lookup here would be ambiguous whenever two forks share a
  // version tag (see ModelCard's targetBackend resolution for the same
  // concern on the run-model path).
  async function selectEngineRepo(engine: EngineId, backendKey: string) {
    setEngineGlobals({ ...engineGlobals, [engine]: { backendKey } })
    window.api.setGlobalEngineBackend(engine, backendKey).catch(() => {})
  }

  async function switchBackend(b: BackendVersion) {
    window.api.setGlobalBackend({ backendKey: b.backendKey, backendVersion: b.name, backendType: b.backendType ?? null }).catch(() => {})
    await storeSwitchBackend(b)
  }

  // Resolve which folders the bottom buttons should open.
  // Preference: starred (main) folder if set, else the default app folder.
  const modelsFolder = mainModelFolder || paths?.models || ''
  const backendFolder = mainBackendFolder || paths?.backend || ''

  // Friendly label: show the starred folder's basename, or "models"/"engines" for defaults.
  const modelsLabel = mainModelFolder ? mainModelFolder.split(/[/\\]/).pop() : 'models'
  const backendLabel = mainBackendFolder ? mainBackendFolder.split(/[/\\]/).pop() : 'engines'

  return (
    <nav className={`sidebar ${compactSidebarEnabled ? 'sidebar-compact' : ''}`}>
      {/* Compact Sidebar Scoped Stylesheet */}
      <style dangerouslySetInnerHTML={{ __html: `
        .sidebar {
          transition: width 220ms cubic-bezier(0.4, 0, 0.2, 1), padding 220ms cubic-bezier(0.4, 0, 0.2, 1);
        }
        .sidebar-compact {
          width: 60px !important;
          overflow-x: hidden !important;
          white-space: nowrap;
          padding: 16px 8px !important;
          align-items: center !important;
        }
        .sidebar-compact:hover {
          width: 220px !important;
          padding: 16px 12px !important;
          align-items: stretch !important;
        }
        .sidebar-compact .nav-section-label {
          opacity: 0;
          height: 0;
          margin: 0;
          padding: 0;
          overflow: hidden;
          transition: opacity 120ms ease, height 220ms ease, margin 220ms ease, padding 220ms ease, visibility 120ms ease;
          visibility: hidden;
        }
        .sidebar-compact:hover .nav-section-label {
          opacity: 1;
          height: auto;
          visibility: visible;
          margin-top: 12px;
          padding: 8px 8px 4px;
        }
        .sidebar-compact .backend-type-switch {
          display: none;
        }
        .sidebar-compact:hover .backend-type-switch {
          display: flex;
        }
        .sidebar-compact .nav-item-text {
          position: absolute !important;
          opacity: 0 !important;
          visibility: hidden !important;
          transition: opacity 120ms ease;
        }
        .sidebar-compact:hover .nav-item-text {
          position: static !important;
          opacity: 1 !important;
          visibility: visible !important;
        }
        .sidebar-compact .nav-item {
          display: flex;
          align-items: center;
          justify-content: center !important;
          width: 44px !important;
          height: 44px !important;
          padding: 0 !important;
          margin: 2px 0;
          transition: width 220ms cubic-bezier(0.4, 0, 0.2, 1), height 220ms ease, padding 220ms ease, margin 220ms ease, justify-content 220ms ease, border-radius 220ms ease;
          border-radius: 8px !important;
          flex-shrink: 0;
        }
        .sidebar-compact:hover .nav-item {
          justify-content: flex-start !important;
          width: 196px !important;
          height: 38px !important;
          padding: 8px 12px !important;
          margin: 0;
          border-radius: var(--radius-sm) !important;
        }
        .sidebar-compact .nav-item svg,
        .sidebar-compact .about-icon {
          flex-shrink: 0;
          margin-right: 0 !important;
          transition: margin-right 220ms ease;
        }
        .sidebar-compact:hover .nav-item svg,
        .sidebar-compact:hover .about-icon {
          margin-right: 12px !important;
        }
        .sidebar-compact .about-icon {
          display: inline-block;
          width: 16px;
          text-align: center;
          line-height: 1;
        }
        .nav-item-row { display: flex; align-items: center; gap: 4px; width: 100%; }
        /* Collapsed compact rail is 60px wide with 8px padding each side --
           44px of content, exactly one nav-item square and no room for a
           second button beside it without overflowing (the rail also clips
           overflow-x, so it would just vanish rather than wrap). Hidden
           here and revealed once the rail expands on hover, same as every
           nav-item's own text label already does. */
        .sidebar-compact .nav-item-row .downloads-menu-btn { display: none; }
        .sidebar-compact:hover .nav-item-row .downloads-menu-btn { display: inline-flex; }
        /* The collapsed rail has 44px of content: one arrow, centered, with
           the same square footprint as a nav-item. The label returns with the
           expanded rail. */
        .sidebar-compact .select-menu-sidebar {
          width: 44px;
          margin: 0 0 4px;
        }
        .sidebar-compact .select-menu-sidebar .select-menu-btn {
          justify-content: center;
          padding: 0;
          height: 36px;
        }
        .sidebar-compact .select-menu-sidebar .select-menu-label {
          position: absolute;
          opacity: 0;
          visibility: hidden;
        }
        .sidebar-compact:hover .select-menu-sidebar {
          width: calc(100% - 20px);
          margin: 0 10px 4px;
        }
        .sidebar-compact:hover .select-menu-sidebar .select-menu-btn {
          justify-content: space-between;
          padding: 8px 16px;
          height: auto;
        }
        .sidebar-compact:hover .select-menu-sidebar .select-menu-label {
          position: static;
          opacity: 1;
          visibility: visible;
        }
        /* Folder buttons hold a name plus a caption: when the rail expands they
           must wrap and grow like they do in the full sidebar, not inherit the
           rail's single-line, fixed-height rules. */
        .sidebar-compact:hover .sidebar-folder-btn .nav-item {
          height: auto !important;
          min-height: 38px;
          white-space: normal;
        }
        .sidebar-compact:hover .sidebar-folder-btn .nav-item-text {
          white-space: normal;
          min-width: 0;
          overflow-wrap: anywhere;
        }
        .sidebar-compact .folder-triggers-container {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 4px;
        }
        .sidebar-compact:hover .folder-triggers-container {
          align-items: stretch;
          width: 100%;
        }
      `}} />

      <span className="nav-section-label">Navigation</span>
      <button
        className={`nav-item ${view === 'cards' ? 'active' : ''}`}
        onClick={() => setView('cards')}
      >
        <LayoutGrid size={16} />
        <span className="nav-item-text">Templates</span>
      </button>
      <button
        className={`nav-item ${view === 'models' ? 'active' : ''}`}
        onClick={() => setView('models')}
      >
        <Database size={16} />
        <span className="nav-item-text">Models</span>
      </button>
      <div className="nav-item-row">
        <button
          className={`nav-item ${view === 'hub' ? 'active' : ''}`}
          onClick={() => setView('hub')}
          style={{ flex: 1, minWidth: 0 }}
        >
          <Search size={16} />
          <span className="nav-item-text">Model Hub</span>
        </button>
        <DownloadsMenu />
      </div>
      <button
        className={`nav-item ${view === 'logs' ? 'active' : ''}`}
        onClick={() => setView('logs')}
      >
        <Terminal size={16} />
        <span className="nav-item-text">Logs</span>
      </button>
      <button
        className={`nav-item ${view === 'board' ? 'active' : ''}`}
        onClick={() => setView('board')}
      >
        <MessageSquare size={16} />
        <span className="nav-item-text">Board</span>
      </button>
      <button
        className={`nav-item ${view === 'monitoring' ? 'active' : ''}`}
        onClick={() => setView('monitoring')}
      >
        <Activity size={16} />
        <span className="nav-item-text">Monitoring</span>
      </button>
      <button
        className={`nav-item ${view === 'overrides' ? 'active' : ''}`}
        onClick={() => setView('overrides')}
      >
        <SlidersHorizontal size={16} />
        <span className="nav-item-text">Overrides</span>
      </button>
      <button
        className={`nav-item ${view === 'settings' ? 'active' : ''}`}
        onClick={() => setView('settings')}
      >
        <Settings size={16} />
        <span className="nav-item-text">Settings</span>
      </button>
      <button
        className={`nav-item ${view === 'about' ? 'active' : ''}`}
        onClick={() => setView('about')}
      >
        <span className="about-icon" style={{ fontSize: 13, fontWeight: 700, fontFamily: 'monospace' }}>i</span>
        <span className="nav-item-text">About</span>
      </button>

      {backends.length > 0 && (
        <>
          <span className="nav-section-label" style={{ marginTop: 12 }}>{ENGINES['llama.cpp'].label}</span>
          {backendGroups.length > 1 && (
            <div className="theme-segmented backend-type-switch" style={{ margin: '0 10px 6px', width: 'auto', display: 'flex' }}>
              {backendGroups.map(g => (
                <button
                  key={g}
                  className={`theme-segmented-btn ${backendTypeFilter === g ? 'active' : ''}`}
                  onClick={() => setBackendTypeFilter(g)}
                  style={{ padding: '4px 9px', fontSize: 11, flex: 1, justifyContent: 'center' }}
                  title={`Show only ${g} backends`}
                >
                  {g}
                </button>
              ))}
            </div>
          )}
          {visibleBackends.length > 1 ? (
            <SelectMenu
              options={visibleBackends.map(b => ({ value: b.id, label: b.displayName }))}
              value={visibleBackends.some(b => b.id === activeBackend?.id) ? activeBackend!.id : ''}
              onChange={id => { const b = visibleBackends.find(x => x.id === id); if (b) switchBackend(b) }}
              placeholder="Select a backend"
              title={activeBackend?.displayName}
            />
          ) : visibleBackends.map((b) => (
            <button
              key={b.id}
              className={`nav-item ${activeBackend?.id === b.id ? 'active' : ''}`}
              onClick={() => switchBackend(b)}
              title={b.displayName}
            >
              <HardDrive size={16} />
              <span className="nav-item-text" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'left' }}>
                {b.displayName}
              </span>
            </button>
          ))}
        </>
      )}

      {/* One section per engine other than llama.cpp that has an install. */}
      {ENGINE_IDS.filter(id => id !== 'llama.cpp').map(id => ENGINES[id]).map(e => {
        // A repo with several builds is one choice.
        const list = backendsOfEngine(allBackends, e.id).filter((b, i, all) => all.findIndex(x => x.backendKey === b.backendKey) === i)
        if (list.length === 0) return null
        const selected = globalBackendOf(e.id, allBackends, activeBackend, engineGlobals)
        return (
          <React.Fragment key={e.id}>
            <span className="nav-section-label" style={{ marginTop: 12 }}>{e.label}</span>
            {list.length > 1 ? (
              <SelectMenu
                options={list.map(b => ({ value: b.backendKey, label: b.displayName }))}
                value={selected?.backendKey || ''}
                onChange={key => selectEngineRepo(e.id, key)}
                title={selected?.displayName}
              />
            ) : (
              <div className="nav-item active" title={list[0].displayName} style={{ cursor: 'default' }}>
                <HardDrive size={16} />
                <span className="nav-item-text" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'left' }}>
                  {list[0].displayName}
                </span>
              </div>
            )}
          </React.Fragment>
        )
      })}

      {allBackends.length === 0 && (
        <>
          <span className="nav-section-label" style={{ marginTop: 12 }}>Engines</span>
          <div className="nav-item-text" style={{ padding: '8px 10px', fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            No engine found.<br />Download one in Settings.
          </div>
        </>
      )}

      {paths && (
        <div className="folder-triggers-container sidebar-folder-btn" style={{ marginTop: 'auto', paddingTop: 12 }}>
          <button
            className="nav-item"
            onClick={() => backendFolder && window.api.openFolder(backendFolder)}
            title={backendFolder}
          >
            <FolderOpen size={16} />
            <span className="nav-item-text">
              <span className="folder-label" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {mainBackendFolder && (
                  <span className="star-mark" style={{ color: '#f5b400' }}><StarShape active size={13} /></span>
                )}
                Open /{backendLabel}
              </span>
              {!mainBackendFolder && <span className="folder-sub">Default Engines Folder</span>}
              {mainBackendFolder && <span className="folder-sub">Main Engines Folder</span>}
            </span>
          </button>
          <button
            className="nav-item"
            onClick={() => modelsFolder && window.api.openFolder(modelsFolder)}
            title={modelsFolder}
          >
            <FolderOpen size={16} />
            <span className="nav-item-text">
              <span className="folder-label" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {mainModelFolder && (
                  <span className="star-mark" style={{ color: '#f5b400' }}><StarShape active size={13} /></span>
                )}
                Open /{modelsLabel}
              </span>
              {!mainModelFolder && <span className="folder-sub">Default Models Folder</span>}
              {mainModelFolder && <span className="folder-sub">Main Models Folder</span>}
            </span>
          </button>
        </div>
      )}
    </nav>
  )
}
