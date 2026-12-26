import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { useStore } from '../store/useStore'
import {
  HardDrive, Download, Trash, X, Link, FolderOpen,
  Pencil, Check, AlertCircle, Loader2, RefreshCw, Search, FilePlus,
  ChevronRight, Eye, Layers, Zap, Group, Ungroup
} from 'lucide-react'
import { formatBytes } from '../utils/format'
import type { ModelGroup, ModelShards } from '../../../shared/types'
import { parseShardName } from '../../../shared/ggufShards'
import { useOverlayClose } from '../hooks/useOverlayClose'
import DownloadRow from './DownloadRow'

function UrlDownloadModal({ onClose }: { onClose: () => void }) {
  const overlayClose = useOverlayClose(onClose)
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [hfFiles, setHfFiles] = useState<{ name: string; size: number; downloadUrl: string }[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  function parseHfRepoId(url: string): string | null {
    const m = url.match(/huggingface\.co\/([^/]+\/[^/]+?)(?:\/|$)/)
    return m ? m[1] : null
  }
  function isDirectGguf(url: string) {
    return url.toLowerCase().includes('.gguf') || url.toLowerCase().includes('.ggml') || url.toLowerCase().includes('.bin') || url.toLowerCase().includes('.basalt') || /\.rad($|\?)/i.test(url)
  }
  async function handleAnalyze() {
    setError(''); setHfFiles([]); setLoading(true)
    try {
      if (isDirectGguf(url)) {
        const filename = url.split('/').pop()?.split('?')[0] || 'model.gguf'
        const folder = url.includes('huggingface.co') ? (parseHfRepoId(url)?.split('/').pop() || 'downloads') : 'downloads'
        await window.api.startModelDownload({ url, filename, modelFolder: folder })
        onClose()
      } else {
        const repoId = parseHfRepoId(url)
        if (!repoId) throw new Error('Unrecognized URL. Paste a direct .gguf link or a HuggingFace model page URL.')
        const res = await window.api.hfGetFiles(repoId)
        if ('error' in res) throw new Error((res as any).error)
        setHfFiles(res as any)
      }
    } catch (e: any) { setError(e.message) }
    finally { setLoading(false) }
  }
  async function handleDownloadFile(file: { name: string; downloadUrl: string }) {
    const repoId = parseHfRepoId(url) || 'downloads'
    await window.api.startModelDownload({ url: file.downloadUrl, filename: file.name, repoId, modelFolder: repoId.split('/').pop() })
    onClose()
  }
  return (
    <div className="modal-overlay" {...overlayClose}>
      <div className="modal modal-wide" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">Download by URL</h2>
        </div>
        <div className="modal-body">
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Paste a direct <strong>.gguf</strong> URL, or a HuggingFace model page link.<br />
            Example: <code>https://huggingface.co/TheBloke/Llama-2-7B-GGUF</code>
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="form-input" style={{ flex: 1 }} type="url" placeholder="https://..." value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleAnalyze()} autoFocus />
            <button className="btn btn-primary" onClick={handleAnalyze} disabled={!url.trim() || loading}>
              {loading ? <Loader2 size={14} className="spin" /> : <Link size={14} />} Analyze
            </button>
          </div>
          {error && <div className="hub-error" style={{ marginTop: 10 }}><AlertCircle size={14} />{error}</div>}
          {hfFiles.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div className="hub-detail-section-label">Choose a GGUF file to download</div>
              {hfFiles.map(f => (
                <div key={f.name} className="hub-file-row" style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="hub-file-name" style={{ fontSize: 12 }}>{f.name}</div>
                    <div className="hub-file-size">{formatBytes(f.size)}</div>
                  </div>
                  <button className="btn btn-primary btn-sm" onClick={() => handleDownloadFile(f)}>
                    <Download size={13} /> Download
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  )
}


// A single model file row inside a group.
// Whether Strata can run a file, from the validation cached with its
// metadata: the best answer of the installed engines.
function StrataChip({ path }: { path: string }) {
  const info = useStore(st => st.ggufMetadata[path]?.strata) as { kind: string; family?: string; model?: string; detail: string } | undefined
  // 'unverified' is what most models get (the engine has nothing to compare
  // them with), so it shows nothing.
  if (!info || info.kind === 'unverified') return null
  const label = info.kind === 'known' ? `Strata ${info.family}/${info.model}`
    : info.kind === 'layout' ? 'Strata: same layout'
    : info.kind === 'untested' ? 'Strata: untested' : 'Strata: no'
  const color = info.kind === 'known' ? 'var(--success)' : info.kind === 'no' ? 'var(--text-muted)' : 'var(--warning)'
  return <span className="mmproj-chip" style={{ color }} title={info.detail}>{label}</span>
}

// Green when every shard of a split model is on disk, red while some are
// missing or still downloading (a download is only a shard once it finishes).
function ShardsChip({ shards }: { shards: ModelShards }) {
  const complete = shards.present === shards.total
  const have = new Set(shards.files.map(f => parseShardName(f.name)?.index))
  const missing = Array.from({ length: shards.total }, (_, i) => i + 1).filter(n => !have.has(n))
  return (
    <span
      className={`shards-chip${complete ? '' : ' incomplete'}`}
      title={complete
        ? `Split into ${shards.total} files, all present`
        : `Missing shard ${missing.join(', ')}. The model cannot load until every shard is present.`}
    >
      {complete ? `${shards.total} shards` : `${shards.present}/${shards.total} shards`}
    </span>
  )
}

function ModelFileRow({
  name, path, size, shards, group, onDeleted, onUngroup, shardFile
}: {
  name: string
  path: string
  size: number
  shards?: ModelShards
  group: ModelGroup
  onDeleted: () => void
  // On the entry of a split model: show its shard files one by one.
  onUngroup?: () => void
  // Set on a row that is one shard file of a split model shown ungrouped;
  // onGroup is on the first of them and folds the set back into one entry.
  shardFile?: { index: number; total: number; onGroup?: () => void }
}) {
  const { setShowCreateModal, setView, setPrefillModelPath } = useStore()
  const [editing, setEditing] = useState(false)
  const [newName, setNewName] = useState(name.replace(/\.[^.]+$/, ''))
  async function handleDelete() {
    const files = shards && !shardFile ? ` and its ${shards.files.length} shard file${shards.files.length !== 1 ? 's' : ''}` : ''
    if (!confirm(`Delete "${name}"${files}? This cannot be undone.`)) return
    const res = await window.api.deleteModel(path, !!shardFile)
    if (res.success) onDeleted()
    else alert('Delete failed: ' + res.error)
  }
  const [rereading, setRereading] = useState(false)
  async function handleReextract() {
    setRereading(true)
    try {
      const res = await window.api.reextractModelMetadata(path)
      if (res.success) useStore.getState().setGgufMetadata(path, res.meta)
      else alert('Metadata extraction failed: ' + res.error)
    } finally {
      setRereading(false)
    }
  }
  async function handleRename() {
    if (!newName.trim() || newName === name.replace(/\.[^.]+$/, '')) { setEditing(false); return }
    const res = await window.api.renameModel(path, newName.trim())
    if (res.success) { setEditing(false); onDeleted() }
    else alert('Rename failed: ' + res.error)
  }
  // Always create a NEW template for this model (never edit an existing
  // one), so this button can be used to quickly create many templates even
  // for the same model — it never switches to "edit existing" mode.
  function handleTemplate() {
    setView('cards')
    setPrefillModelPath(path)
    setShowCreateModal(true, null)
  }
  // Size breakdown: if mmproj exists in the folder, show Total / Model + mmproj.
  const mmproj = group.mmproj
  const totalWithMmproj = mmproj ? size + mmproj.size : size
  return (
    <div className="models-file-row">
      <div className="models-file-icon"><HardDrive size={16} /></div>
      <div className="models-file-meta">
        {editing ? (
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input className="form-input" style={{ padding: '4px 8px', fontSize: 12, flex: 1 }} value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleRename(); if (e.key === 'Escape') setEditing(false) }} autoFocus />
            <button className="btn btn-primary btn-sm btn-icon" onClick={handleRename}><Check size={13} /></button>
            <button className="btn btn-ghost btn-sm btn-icon" onClick={() => setEditing(false)}><X size={13} /></button>
          </div>
        ) : (
          <span className="models-file-name">{name}</span>
        )}
        {shardFile ? (
          <div className="model-size-breakdown">
            <span className="total-chip">Shard: {formatBytes(size)}</span>
            <span className="shard-index-chip">{shardFile.index}/{shardFile.total}</span>
            {shards && <ShardsChip shards={shards} />}
          </div>
        ) : mmproj ? (
          <div className="model-size-breakdown">
            <span className="total-chip">Total: {formatBytes(totalWithMmproj)}</span>
            <span>Model: {formatBytes(size)}</span>
            {shards && <ShardsChip shards={shards} />}
            <StrataChip path={path} />
            <span className="mmproj-chip">+ mmproj {formatBytes(mmproj.size)}</span>
          </div>
        ) : (
          <div className="model-size-breakdown">
            <span className="total-chip">Model: {formatBytes(size)}</span>
            {shards && <ShardsChip shards={shards} />}
            <StrataChip path={path} />
          </div>
        )}
      </div>
      <div className="models-file-actions">
        {onUngroup && (
          <button className="btn btn-ghost btn-icon" onClick={onUngroup} title="Show each shard file separately">
            <Ungroup size={14} />
          </button>
        )}
        {shardFile?.onGroup && (
          <button className="btn btn-ghost btn-icon" onClick={shardFile.onGroup} title="Group the shards into one entry">
            <Group size={14} />
          </button>
        )}
        <button
          className="btn btn-ghost btn-icon"
          onClick={handleTemplate}
          disabled={!!shardFile && shardFile.index !== 1}
          title={shardFile && shardFile.index !== 1 ? 'A template uses the first shard of a split model' : 'Create a new template for this model'}
        >
          <FilePlus size={14} />
        </button>
        <button
          className="btn btn-ghost btn-icon"
          onClick={() => setEditing(true)}
          title={shardFile ? 'Rename the whole model from its grouped entry' : 'Rename'}
          disabled={!!shardFile}
        ><Pencil size={14} /></button>
        <button className="btn btn-ghost btn-icon" onClick={handleReextract} disabled={rereading} title="Re-extract metadata for this model">
          <Layers size={14} className={rereading ? 'spin' : ''} />
        </button>
        <button className="btn btn-ghost btn-icon" onClick={() => window.api.openFolder(group.folderPath)} title="Open folder"><FolderOpen size={14} /></button>
        <button className="btn btn-ghost btn-icon text-danger" onClick={handleDelete} title={shardFile ? 'Delete this shard file only' : 'Delete'}><Trash size={14} /></button>
      </div>
    </div>
  )
}

// Delete for the files a folder's models share (projectors, drafters, companions).
function DeleteFileButton({ name, path, onDeleted }: { name: string; path: string; onDeleted: () => void }) {
  async function remove() {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return
    const res = await window.api.deleteModel(path)
    if (res.success) onDeleted()
    else alert('Delete failed: ' + res.error)
  }
  return (
    <div className="models-file-actions">
      <button className="btn btn-ghost btn-icon text-danger" onClick={remove} title="Delete"><Trash size={14} /></button>
    </div>
  )
}

// A model group (folder) — expandable to show its model files.
function ModelGroupCard({ group, onDeleted }: { group: ModelGroup; onDeleted: () => void }) {
  const { expandedModelGroups, toggleModelGroup, ungroupedShardSets, toggleShardSetGrouping } = useStore()
  const expanded = !!expandedModelGroups[group.folderPath]
  const mmproj = group.mmproj
  const mmprojs = group.mmprojs?.length ? group.mmprojs : mmproj ? [mmproj] : []
  // Strata packs get their picture reader (Vision) and Hy4-Flash its Engram shard as .strata files of their own.
  const companions = group.strataCompanions ?? []
  const packsOnly = group.models.every(m => /\.strata$/i.test(m.name)) && (group.models.length > 0 || companions.length > 0)
  const hasVision = companions.some(c => c.role === 'vision')
  // Loose files at the top of a models folder form a group too; that folder itself is never deleted.
  const deletable = group.folderPath !== group.rootPath
  async function handleDeleteFolder(e: React.MouseEvent) {
    e.stopPropagation()
    const info = await window.api.describeModelFolder(group.folderPath)
    if (!info.success) { alert('Delete failed: ' + info.error); return }
    const inside = `${info.files} file${info.files !== 1 ? 's' : ''}${info.folders ? `, ${info.folders} subfolder${info.folders !== 1 ? 's' : ''}` : ''} (${formatBytes(info.bytes ?? 0)})`
    if (!confirm(`Delete the folder "${group.folder}" and everything in it: ${inside}?\n\n${group.folderPath}\n\nThis cannot be undone.`)) return
    const res = await window.api.deleteModelFolder(group.folderPath)
    if (res.success) onDeleted()
    else alert('Delete failed: ' + res.error)
  }
  return (
    <div className="model-group">
      <div className="model-group-header" onClick={() => toggleModelGroup(group.folderPath)}>
        <ChevronRight size={16} className={`model-group-chevron ${expanded ? 'open' : ''}`} />
        <Layers size={15} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
        <span className="model-group-name" title={group.folderPath}>{group.folder}</span>
        {group.external && <span className="external-tag" title="Model from an external folder">External</span>}
        {mmproj ? (
          <span className="mmproj-badge" title={mmprojs.map(m => m.name).join('\n')}>
            <Eye size={11} /> {mmprojs.length > 1 ? `${mmprojs.length} mmproj` : 'mmproj'}
          </span>
        ) : packsOnly ? (
          hasVision && (
            <span className="mmproj-badge" title={companions.filter(c => c.role === 'vision').map(c => c.name).join('\n')}>
              <Eye size={11} /> Vision
            </span>
          )
        ) : (
          <span className="mmproj-badge absent" title="No multimodal projector detected">no mmproj</span>
        )}
        <span className="model-group-count">{group.models.length} model{group.models.length !== 1 ? 's' : ''}</span>
        <span className="model-group-size">
          {mmproj
            ? `Total ${formatBytes(group.totalSize)}`
            : formatBytes(group.totalSize)}
        </span>
        {deletable && (
          <button className="btn btn-ghost btn-icon text-danger" style={{ margin: '-6px -4px -6px 0' }} onClick={handleDeleteFolder} title="Delete folder"><Trash size={14} /></button>
        )}
      </div>
      {expanded && (
        <div className="model-group-body">
          {group.models.flatMap(m => {
            const setKey = `${group.folderPath}::${m.name}::${m.shards?.total ?? 1}`
            if (m.shards && ungroupedShardSets[setKey]) {
              return m.shards.files.map((file, i) => (
                <ModelFileRow
                  key={file.path}
                  name={file.name}
                  path={file.path}
                  size={file.size}
                  shards={i === 0 ? m.shards : undefined}
                  shardFile={{
                    index: parseShardName(file.name)?.index ?? i + 1,
                    total: m.shards!.total,
                    onGroup: i === 0 ? () => toggleShardSetGrouping(setKey) : undefined
                  }}
                  group={group}
                  onDeleted={onDeleted}
                />
              ))
            }
            return [(
              <ModelFileRow
                key={m.path}
                name={m.name}
                path={m.path}
                size={m.size}
                shards={m.shards}
                onUngroup={m.shards ? () => toggleShardSetGrouping(setKey) : undefined}
                group={group}
                onDeleted={onDeleted}
              />
            )]
          })}
          {mmprojs.map((p, i) => (
            <div key={p.path} className="models-file-row" style={{ opacity: i === 0 ? 0.7 : 0.55 }} title="Multimodal projector — shared by all models in this folder. Not listed as a separate model.">
              <div className="models-file-icon"><Eye size={16} /></div>
              <div className="models-file-meta">
                <span className="models-file-name" style={{ color: i === 0 ? 'var(--success)' : 'var(--text-secondary)' }}>{p.name}</span>
                <div className="model-size-breakdown">
                  <span className="mmproj-chip">mmproj{p.quant ? ` ${p.quant}` : ''} {formatBytes(p.size)}</span>
                  <span style={{ fontSize: 10 }}>
                    {i === 0
                      ? (mmprojs.length > 1 ? 'default (most precise), auto-detected' : 'auto-detected, shared by this folder')
                      : 'also detected; a Template can pick it'}
                  </span>
                </div>
              </div>
              <DeleteFileButton name={p.name} path={p.path} onDeleted={onDeleted} />
            </div>
          ))}
          {companions.map(c => (
            <div key={c.path} className="models-file-row" style={{ opacity: 0.7 }}
              title={c.role === 'vision' ? 'Picture reader of the Strata packs in this folder. Not listed as a separate model.' : "Engram shard of Hy4-Flash. Not listed as a separate model."}>
              <div className="models-file-icon">{c.role === 'vision' ? <Eye size={16} /> : <Layers size={16} />}</div>
              <div className="models-file-meta">
                <span className="models-file-name" style={{ color: 'var(--text-secondary)' }}>{c.name}</span>
                <div className="model-size-breakdown">
                  <span className="mmproj-chip">{c.role === 'vision' ? 'Vision' : 'Engram'} {formatBytes(c.size)}</span>
                  <span style={{ fontSize: 10 }}>Strata companion file, auto-detected</span>
                </div>
              </div>
              <DeleteFileButton name={c.name} path={c.path} onDeleted={onDeleted} />
            </div>
          ))}
          {/* Speculative-decoding sidecar files (draft/EAGLE3/DSpark2/DFlash2
              heads) — same non-interactive treatment as mmproj above: shown
              here for visibility, but never selectable as a Model File
              (they're excluded from `group.models` entirely on the backend). */}
          {group.specDecodeSidecars?.map(s => (
            <div key={s.path} className="models-file-row" style={{ opacity: 0.7 }} title={`${s.label} (Tier ${s.tier}) speculative-decoding sidecar — detected alongside this folder's model(s), not listed as a separate model.`}>
              <div className="models-file-icon"><Zap size={16} /></div>
              <div className="models-file-meta">
                <span className="models-file-name" style={{ color: '#3b82f6' }}>{s.name}</span>
                <div className="model-size-breakdown">
                  <span className="mmproj-chip" style={{ background: 'rgba(59,130,246,.12)', color: '#3b82f6' }}>T{s.tier} · {s.label} · {formatBytes(s.size)}</span>
                  <span style={{ fontSize: 10 }}>speculative decoding sidecar, auto-detected</span>
                </div>
              </div>
              <DeleteFileButton name={s.name} path={s.path} onDeleted={onDeleted} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function ModelsView() {
  const { models, setModels, modelDownloads, upsertModelDownload, paths, clearGgufMetadataAll } = useStore()
  const [showUrlModal, setShowUrlModal] = useState(false)
  const [loading, setLoading] = useState(false)
  const [reextracting, setReextracting] = useState(false)
  const [filter, setFilter] = useState('')

  const totalModelFiles = useMemo(() => models.reduce((a, g) => a + g.models.length, 0), [models])
  const filteredGroups = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return models
    return models
      .map(g => ({
        ...g,
        models: g.models.filter(m => m.name.toLowerCase().includes(q))
      }))
      .filter(g => g.folder.toLowerCase().includes(q) || g.models.length > 0)
  }, [models, filter])

  const refresh = useCallback(async () => {
    setLoading(true)
    const m = await window.api.listModels()
    setModels(m)
    setLoading(false)
  }, [setModels])

  // Wipes the persisted and in-memory metadata caches, then relists: the
  // main process re-extracts every model the cache no longer has.
  const reextractAll = useCallback(async () => {
    if (reextracting) return
    if (!confirm('This deletes all stored model metadata and re-extracts it from scratch for every detected model. This can take a while for large libraries. Continue?')) return
    setReextracting(true)
    try {
      await window.api.clearMetadataCache?.()
      clearGgufMetadataAll()
      setModels(await window.api.listModels())
    } finally {
      setReextracting(false)
    }
  }, [reextracting, clearGgufMetadataAll, setModels])

  useEffect(() => {
    refresh()
    window.api.listModelDownloads().then((list: any[]) => {
      list.forEach(dl => upsertModelDownload(dl))
    })
  }, [])

  const downloads = Object.values(modelDownloads)
  const activeDownloads = downloads.filter(d => d.phase !== 'cancelled')

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Models</h1>
          <p className="page-subtitle">
            {filter ? `${filteredGroups.length} of ${models.length} folders` : models.length} folder{models.length !== 1 ? 's' : ''}
            {' · '}{totalModelFiles} model{totalModelFiles !== 1 ? 's' : ''}
            {activeDownloads.length > 0 ? ` · ${activeDownloads.length} downloading` : ''}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn btn-ghost btn-icon" onClick={refresh} title="Refresh" disabled={loading}>
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
          </button>
          {/* Manual full re-extraction — clears stored metadata for every
              detected model and re-runs extraction from scratch. */}
          <button
            className="btn btn-ghost btn-icon"
            onClick={reextractAll}
            disabled={reextracting}
            title="Reextract model data — delete all stored metadata and re-extract it from every detected model"
          >
            <Layers size={15} className={reextracting ? 'spin' : ''} />
          </button>
          <button className="btn btn-secondary" onClick={() => paths && window.api.openFolder(paths.mainModelFolder || paths.models)} disabled={!paths}>
            <FolderOpen size={15} /> Open Folder
          </button>
          <button className="btn btn-primary" onClick={() => setShowUrlModal(true)}>
            <Download size={15} /> Download by URL
          </button>
        </div>
      </div>

      {activeDownloads.length > 0 && (
        <div className="models-section">
          <div className="models-section-title">
            <Loader2 size={13} className="spin" /> Active Downloads
          </div>
          {activeDownloads.map(dl => <DownloadRow key={dl.id} dl={dl} />)}
        </div>
      )}

      <div className="models-section">
        <div className="models-section-title">
          <HardDrive size={13} /> Installed Models
        </div>
        {models.length > 0 && (
          <div className="params-search-box">
            <Search size={16} style={{ color: 'var(--text-muted)' }} />
            <input
              type="text"
              className="form-input"
              placeholder="Filter models by name or folder..."
              value={filter}
              onChange={e => setFilter(e.target.value)}
            />
            {filter && (
              <button className="btn btn-ghost btn-icon" onClick={() => setFilter('')} title="Clear filter" style={{ padding: 4 }}>
                <X size={14} />
              </button>
            )}
          </div>
        )}
        {loading && models.length === 0 && (
          <div style={{ textAlign: 'center', padding: '32px', color: 'var(--text-muted)', fontSize: 13 }}>
            <Loader2 size={16} className="spin" style={{ display: 'block', margin: '0 auto 8px' }} /> Loading...
          </div>
        )}
        {!loading && models.length === 0 && (
          <div className="empty-state" style={{ padding: '40px 24px' }}>
            <div className="empty-state-icon"><HardDrive size={28} /></div>
            <h3>No models yet</h3>
            <p>Download a model from the Model Hub or use the "Download by URL" button.</p>
            <button className="btn btn-primary" onClick={() => setShowUrlModal(true)}>
              <Download size={15} /> Download by URL
            </button>
          </div>
        )}
        {models.length > 0 && filteredGroups.length === 0 && (
          <div style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)', fontSize: 13 }}>
            No models match "{filter}"
          </div>
        )}
        {filteredGroups.map(g => (
          <ModelGroupCard key={g.folderPath} group={g} onDeleted={refresh} />
        ))}
      </div>
      {showUrlModal && <UrlDownloadModal onClose={() => { setShowUrlModal(false); refresh() }} />}
    </div>
  )
}
