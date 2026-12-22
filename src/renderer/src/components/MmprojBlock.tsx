import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Eye, FolderOpen, Image as ImageIcon, XCircle } from 'lucide-react'
import { useStore } from '../store/useStore'
import SelectMenu from './SelectMenu'
import { modelEntryHasPath } from '../../../shared/ggufShards'
import { MMPROJ_OFFLOAD_MODE_KEY, MMPROJ_PINNED_KEY, getMmprojOffloadMode, resolveMmprojOffloadToRam } from '../../../shared/mmprojOffload'
import type { MmprojOffloadMode } from '../../../shared/types'
import { formatBytes } from '../utils/format'
import type { BlockEnv } from './CardBlocks'

// The multimodal projector block. Without `auto` it is a switch and a choice among the projector files next to the
// model (any card can use it). With `auto` it is the app's own handling: the projector is switched on by itself when
// one is found (unless Overrides say otherwise), Automatic picks the best file and Manual takes a path, and the
// offload and device choices of the llama.cpp engine can be added (`offload`, `device`).

const MANUAL_KEY = '__mmproj_manual'
const ENABLED_KEY = '__mmproj_enabled'

// The projector files found next to a model, best first.
function useDetectedProjectors(modelPath: string) {
  const models = useStore(s => s.models)
  return useMemo(() => {
    if (!modelPath) return []
    const g = models.find(x => x.models.some(m => modelEntryHasPath(m, modelPath)))
    return g?.mmprojs ?? (g?.mmproj ? [g.mmproj] : [])
  }, [models, modelPath])
}

const argLine = (cmd: { arg: string; short?: string; description: string }): string =>
  `${cmd.arg}${cmd.short ? `, ${cmd.short}` : ''} · ${cmd.description}`

export function MmprojBlock(env: BlockEnv) {
  return env.block.auto ? <AutoMmproj {...env} /> : <PlainMmproj {...env} />
}

function PlainMmproj({ block: b, params, shown, ctx, disabled, isDisabled, update, renderField }: BlockEnv) {
  // On with no file chosen yet: the path box is shown and waits for one.
  const [waiting, setWaiting] = useState(false)
  const cmd = b.arg ? params.get(b.arg) : undefined
  const detected = useDetectedProjectors(ctx.model?.path ?? '')
  if (!cmd || !b.arg) return null
  const value = typeof shown[b.arg] === 'string' ? (shown[b.arg] as string) : ''
  const on = value !== '' || waiting
  const off = !!disabled || isDisabled(b.arg)
  const inUse = detected.find(m => m.path === value)
  return (
    <div className="mmproj-widget">
      <div className="mmproj-widget-title"><ImageIcon size={15} /> {b.label ?? cmd.label}</div>
      <div className="mmproj-widget-arg">{argLine(cmd)}</div>
      <div className="mmproj-widget-row">
        <span className="mmproj-widget-label">Enable {(b.label ?? cmd.label).toLowerCase()}</span>
        <div className="toggle-wrap">
          <label className="toggle" style={off ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
            <input type="checkbox" checked={on} disabled={off} onChange={e => {
              setWaiting(e.target.checked && !detected[0])
              update(cmd, b.arg!, e.target.checked ? (detected[0]?.path ?? null) : null)
            }} />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
      </div>
      {on && (
        <div className="mmproj-widget-row">
          <span className="mmproj-widget-label">File</span>
          {detected.length > 0 ? (
            <select className="form-input mono" style={{ width: 320, maxWidth: '100%', fontSize: 12 }} value={inUse ? value : ''} disabled={off}
              onChange={e => update(cmd, b.arg!, e.target.value || null)}>
              {!inUse && <option value="">{value ? value : 'Choose a file'}</option>}
              {detected.map(m => <option key={m.path} value={m.path}>{m.name ?? m.path}</option>)}
            </select>
          ) : (
            <input className="form-input mono" style={{ width: 320, maxWidth: '100%', fontSize: 12 }} value={value} disabled={off}
              placeholder={cmd.placeholder ?? 'Path to the projector file'} onChange={e => update(cmd, b.arg!, e.target.value || null)} />
          )}
        </div>
      )}
      {on && detected.length === 0 && <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 4 }}>No projector file was found next to the model.</div>}
      {(b.fields ?? []).map(a => { const p = params.get(a); return p ? <div key={a} style={on ? undefined : { opacity: 0.5 }}>{renderField(p)}</div> : null })}
    </div>
  )
}

function AutoMmproj({ block: b, params, args, ctx, disabled, commit, argsRef, backend }: BlockEnv) {
  const modelDefaults = useStore(s => s.modelDefaults)
  const vramInfo = useStore(s => s.vramInfo)
  const arg = b.arg ?? '--mmproj'
  const cmd = params.get(arg)
  const detectedAll = useDetectedProjectors(ctx.model?.path ?? '')
  // The one in use is the one the Template already points at when it is among them (picked by the user, or
  // before), else the best: so Automatic keeps a choice and falls back to the best when the chosen file is gone.
  const detected = detectedAll.find(m => m.path === args[arg]) ?? detectedAll[0] ?? null
  const value = args[arg]
  const manuallyToggled = args[MANUAL_KEY] === true
  // A Template nobody touched has the projector on when one is found, unless Overrides say it should not be.
  const on = manuallyToggled ? args[ENABLED_KEY] !== false : (!!detected && modelDefaults.autoEnableMmproj !== false)
  const offloadMode = getMmprojOffloadMode(args)
  const offloadToRam = !!b.offload && resolveMmprojOffloadToRam(offloadMode, modelDefaults.mmprojOffloadToRam)
  // Picking the projector's GPU only makes sense with several GPUs and the projector on a GPU.
  const showDevice = !!b.device && (vramInfo?.gpuCount ?? 1) > 1 && !offloadToRam
  // The build's own device list (cached in the main process); empty until it arrives or when it cannot be read,
  // and the field then takes typed text.
  const [devices, setDevices] = useState<{ name: string; description: string }[]>([])
  const devPath = backend?.path ?? null
  const devExe = backend?.exe ?? null
  useEffect(() => {
    setDevices([])
    if (!showDevice || !devPath || !devExe) return
    let alive = true
    window.api.listLlamaDevices(devPath, devExe).then(d => { if (alive) setDevices(d) }).catch(() => {})
    return () => { alive = false }
  }, [showDevice, devPath, devExe])
  const mode: 'auto' | 'manual' = useMemo(() => {
    if (!on) return 'manual'
    if (detected && value === detected.path) return 'auto'
    return manuallyToggled ? 'manual' : 'auto'
  }, [on, value, detected, manuallyToggled])

  // Auto-select the detected projector while it is on, unless the user pinned a path of their own. Based on the
  // latest arguments, not on `args`: other blocks
  // that fix things on mount may have committed in the same flush. Deferred a tick, as the chat blocks do: the
  // editor's own effects of this flush put its copy of the arguments back to what the render had, and would undo a
  // change made before them.
  useEffect(() => {
    if (disabled) return
    const timer = setTimeout(() => {
      const cur = argsRef?.current ?? args
      if (on && detected) {
        const pinned = cur[MMPROJ_PINNED_KEY] === true && !!cur[arg]
        if (!pinned && cur[arg] !== detected.path) commit({ ...cur, [arg]: detected.path }, { silent: true })
      } else if (!manuallyToggled && !detected && cur[arg] !== undefined) {
        // Nothing found and the user has not decided: the argument goes.
        const next = { ...cur }
        delete next[arg]
        commit(next, { silent: true })
      }
    }, 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detected, disabled, on, manuallyToggled])

  if (!cmd) return null
  const label = b.label ?? cmd.label
  const dim = on ? {} : { opacity: 0.5 }
  const setOn = (enable: boolean): void => {
    const next: Record<string, unknown> = { ...args, [MANUAL_KEY]: true, [ENABLED_KEY]: enable }
    // Off removes the argument; on uses the detected file, else keeps a typed path.
    if (!enable) { delete next[arg]; delete next[MMPROJ_PINNED_KEY] }
    else if (!next[arg]) next[arg] = detected ? detected.path : ''
    commit(next)
  }
  // Clicking Manual opens the file picker at once.
  const setMode = async (to: 'auto' | 'manual'): Promise<void> => {
    const next: Record<string, unknown> = { ...args, [MANUAL_KEY]: true, [ENABLED_KEY]: true }
    delete next['__mmproj_disabled']
    if (to === 'auto') {
      next[arg] = detected ? detected.path : ''
      delete next[MMPROJ_PINNED_KEY]
    } else if (!disabled) {
      const f = await window.api?.pickAnyFile?.()
      // Cancelled: still switches to Manual, with what is there.
      if (f) { next[arg] = f; next[MMPROJ_PINNED_KEY] = true }
      else if (!next[arg]) next[arg] = detected ? detected.path : ''
    }
    commit(next)
  }
  // A path that is not one of the detected files is the user's own and stays.
  const setPath = (p: string): void => {
    const next: Record<string, unknown> = { ...args, [arg]: p }
    if (p && !detectedAll.some(m => m.path === p)) next[MMPROJ_PINNED_KEY] = true
    else delete next[MMPROJ_PINNED_KEY]
    commit(next)
  }
  const setOffload = (to: MmprojOffloadMode): void => {
    const next = { ...args }
    // 'follow' is the absence of the key, so an untouched Template stays clean.
    if (to === 'follow') delete next[MMPROJ_OFFLOAD_MODE_KEY]
    else next[MMPROJ_OFFLOAD_MODE_KEY] = to
    commit(next)
  }
  const device = b.device ? args[b.device] : undefined
  const setDevice = (v: string): void => {
    const next = { ...args }
    if (v.trim()) next[b.device!] = v
    else delete next[b.device!]
    commit(next)
  }
  return (
    <div className="mmproj-widget">
      <div className="mmproj-widget-title"><ImageIcon size={15} /> {label}</div>
      <div className="mmproj-widget-arg">{argLine(cmd)}</div>
      <div className="mmproj-widget-row">
        <span className="mmproj-widget-label">Enable {label.toLowerCase()}</span>
        <div className="toggle-wrap">
          <label className="toggle" style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
            <input type="checkbox" checked={on} onChange={e => setOn(e.target.checked)} disabled={disabled} />
            <span className="toggle-track"></span><span className="toggle-thumb"></span>
          </label>
        </div>
      </div>
      {/* Where the projector lives. Follow global / Disabled / Enabled, the same control as Automatic Checkpoint
          Saving. Enabled = RAM (the flag, keeps VRAM for the model); Disabled = GPU, the llama-server default,
          which needs no flag. Dimmed while the projector is off, but still settable ahead of enabling it. */}
      {b.offload && (
        <>
          <div className="mmproj-widget-row" style={dim}>
            <span className="mmproj-widget-label">Offload mmproj to RAM</span>
            <div className="theme-segmented">
              {(['follow', 'disabled', 'enabled'] as const).map(m => (
                <button key={m} type="button" className={`theme-segmented-btn ${offloadMode === m ? 'active' : ''}`} onClick={() => setOffload(m)} disabled={disabled}>
                  {m === 'follow' ? 'Follow global' : m === 'disabled' ? 'Disabled' : 'Enabled'}
                </button>
              ))}
            </div>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 4, marginBottom: 6 }}>
            {offloadMode === 'follow' && `${b.offload}: Follows Overrides: currently ${modelDefaults.mmprojOffloadToRam ? 'on, so the projector stays in RAM' : 'off, so the projector is offloaded to the GPU'}.`}
            {offloadMode === 'disabled' && `${b.offload}: The projector is offloaded to the GPU (llama-server default), even while the global switch is on.`}
            {offloadMode === 'enabled' && `${b.offload}: The projector stays in RAM to preserve faster memory for the model, even while the global switch is off.`}
          </div>
        </>
      )}
      {showDevice && (
        <div className="mmproj-widget-row" style={dim}>
          <span className="mmproj-widget-label">Projector GPU</span>
          {devices.length > 0 ? (
            <SelectMenu
              variant="compact"
              style={{ width: 280, maxWidth: '100%' }}
              value={typeof device === 'string' ? device : ''}
              disabled={disabled}
              options={[
                { value: '', label: 'Auto (llama.cpp default)' },
                ...devices.map(d => ({ value: d.name, label: `${d.name}: ${d.description}` })),
                ...(typeof device === 'string' && device && !devices.some(d => d.name === device)
                  ? [{ value: device, label: `${device} (not listed)` }] : [])
              ]}
              onChange={setDevice}
            />
          ) : (
            <input
              type="text" className="form-input mono" style={{ width: 180, fontSize: 12 }}
              value={typeof device === 'string' ? device : ''}
              placeholder="CUDA1 (default: auto)"
              title={`${b.device}: device name as shown by llama-server --list-devices`}
              disabled={disabled}
              onChange={e => setDevice(e.target.value)}
            />
          )}
        </div>
      )}
      {/* Selection + status stay visible (dimmed, not hidden) when the projector is off, so the user can see and
          change what WOULD be used without first re-enabling it. */}
      <div className="mmproj-widget-row" style={dim}>
        <span className="mmproj-widget-label">mmproj selection</span>
        <div className="mmproj-mode-toggle">
          <button type="button" className={`mmproj-mode-btn ${mode === 'auto' ? 'active' : ''}`} onClick={() => setMode('auto')} disabled={disabled || !on}>Automatic</button>
          <button type="button" className={`mmproj-mode-btn ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')} disabled={disabled || !on}>Manual</button>
        </div>
      </div>
      <div className="mmproj-widget-row" style={dim}>
        <span className="mmproj-widget-label">Status</span>
        {detected
          ? <span className="mmproj-commentary detected"><CheckCircle2 size={13} /> {detectedAll.length > 1 ? `${detectedAll.length} mmproj files detected` : 'mmproj detected'}</span>
          : <span className="mmproj-commentary absent"><XCircle size={13} /> mmproj not detected</span>}
      </div>
      {/* Several projectors of the model (BF16, F16, Q8_0, ...): the best one is used automatically; this picks
          another of the detected ones. */}
      {detectedAll.length > 1 && (
        <div className="mmproj-widget-row" style={dim}>
          <span className="mmproj-widget-label">Detected projector</span>
          <SelectMenu
            variant="compact"
            style={{ width: 280, maxWidth: '100%' }}
            value={detected?.path ?? ''}
            disabled={disabled || !on}
            options={detectedAll.map((m, i) => ({ value: m.path, label: `${m.quant ?? m.name} (${formatBytes(m.size)})${i === 0 ? ' - default' : ''}` }))}
            onChange={p => setPath(p)}
          />
        </div>
      )}
      {mode === 'auto' && detected && on && <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>Using: {detected.path}</div>}
      {/* Manual path input + browse button, always visible in manual mode */}
      {mode === 'manual' && on && (
        <div className="mmproj-manual-row">
          <input type="text" className="form-input mono" style={{ flex: 1, minWidth: 0, fontSize: 12 }} value={typeof value === 'string' ? value : ''} placeholder={cmd.placeholder ?? '/path/to/mmproj.gguf'} onChange={e => setPath(e.target.value)} disabled={disabled} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={async () => { const f = await window.api?.pickAnyFile?.(); if (f) setPath(f) }} disabled={disabled} title="Browse"><FolderOpen size={14} /></button>
          {detected && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPath(detected.path)} disabled={disabled} title="Use detected mmproj"><Eye size={14} /> Use detected</button>}
        </div>
      )}
    </div>
  )
}
