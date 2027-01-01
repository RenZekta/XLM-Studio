import React, { useEffect, useState } from 'react'
import { Check, Gauge } from 'lucide-react'
import { useStore } from '../store/useStore'
import { reservedSystemRam } from '../../../shared/ramReserve'
import { kvTypes, planRadiance, recommendRadiance, type RadianceModel, type RadianceSettings } from '../../../shared/radianceMemory'
import { Banner } from './paramParts'

// Memory figures and recommendations for a Radiance Template. Nothing changes until a tick is clicked.

interface Props {
  modelPath: string
  args: Record<string, any>                 // the Template's own
  shown: Record<string, unknown>            // what a launch would send
  isLocked: (arg: string) => boolean
  commit: (next: Record<string, any>) => void
  disabled?: boolean
}

const gb = (mb: number) => `${(mb / 1024).toFixed(mb < 10240 ? 2 : 1)} GB`
const tokens = (n: number) => n.toLocaleString('en-US')

export default function RadianceMemoryPanel({ modelPath, args, shown, isLocked, commit, disabled }: Props): React.ReactElement {
  const { vramInfo, modelDefaults, systemRam } = useStore()
  const [loaded, setLoaded] = useState<{ path: string; model?: RadianceModel; pinLimitMB?: number | null; error?: string }>({ path: '' })
  useEffect(() => {
    let live = true
    window.api?.radianceModel?.(modelPath)
      .then(r => { if (live) setLoaded({ path: modelPath, ...r }) }).catch(e => { if (live) setLoaded({ path: modelPath, error: String(e) }) })
    return () => { live = false }
  }, [modelPath])

  if (loaded.path !== modelPath) return <Banner tone="muted">Reading the model's weight table...</Banner>
  const model = loaded.model
  if (!model) return <Banner tone="warning">The model's weights could not be read: {loaded.error}</Banner>
  const card = vramInfo?.totalVRAMMB || 0
  if (!card || !systemRam?.totalRAMMB) return <Banner tone="muted">Memory figures of this machine are not available yet.</Banner>

  const useFree = !!modelDefaults.useCurrentMemState
  const ram = reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB)!
  const number = (arg: string) => Number(shown[arg]) || 0
  const settings: RadianceSettings = {
    context: number('--max-model-len'),
    kvType: String(shown['--kv-cache-dtype'] || 'bf16'),
    stateType: String(shown['--state-cache-dtype'] || 'f32'),
    sequences: number('--max-num-seqs'),
    batchTokens: number('--max-num-batched-tokens'),
    tp: number('--tp') || 1,
    gpuMemoryMB: number('--gpu-memory-mib'),
    gpuHeadroomMB: number('--gpu-headroom-mib'),
    hostHeadroomMB: number('--host-headroom-mib'),
    prefixCacheMB: number('--prefix-cache-mib'),
    drafter: String(shown['--num-speculative-tokens'] ?? '') !== '0',
    tower: String(shown['--mm-max-patches'] ?? '') === '0' ? 'off' : String(shown['--vision-tower-placement'] || 'ram'),
    snapshots: shown['--checkpoint-slots'] === undefined || shown['--checkpoint-slots'] === '' ? -1 : number('--checkpoint-slots'),
    embeddingInVram: shown['--embedding-placement'] === 'vram'
  }
  const hardware = {
    cardMB: card, cardFreeMB: useFree ? vramInfo?.freeVRAMMB || 0 : null,
    ramMB: systemRam.totalRAMMB, ramFreeMB: useFree ? ram.freeRAMMB : ram.totalRAMMB, pinLimitMB: loaded.pinLimitMB
  }
  // A KV format this architecture refuses stops the launch, so the figures assume the one it will get.
  const formats = kvTypes(model.arch)
  const refused = !formats.includes(settings.kvType)
  if (refused) settings.kvType = formats.includes('fp8') ? 'fp8' : formats[0]
  const { plan, tower } = isLocked('--vision-tower-placement')
    ? { plan: planRadiance(model, settings, hardware), tower: settings.tower }
    : recommendRadiance(model, settings, hardware)
  const moves = tower !== settings.tower
  const towerChange: Record<string, unknown> = moves ? { '--vision-tower-placement': tower } : {}
  const where = tower === 'disk' ? 'disk (read for each image)' : 'system RAM'
  const { tp } = settings
  const cards = vramInfo?.gpuCount || 1
  const pool = Number(args['--host-pool-mib']) || 0

  // Sets the given values; null takes a parameter out of the Template.
  const apply = (changes: Record<string, unknown>) => {
    const next = { ...args }
    for (const [arg, value] of Object.entries(changes)) {
      if (value === null) delete next[arg]
      else next[arg] = value
    }
    commit(next)
  }
  // Takes back what an earlier recommendation set for a model that did not fit.
  const inVram = (): Record<string, unknown> => ({
    '--host-pool-mib': null, '--weights-disk-tier': null,
    ...(args['--placement'] === 'layer_offload' ? { '--placement': null } : {})
  })
  const needsPool = plan.hostPoolMB > 0 || plan.diskMB > 0
  const poolChanges: Record<string, unknown> = needsPool
    ? {
        ...towerChange,
        '--host-pool-mib': plan.hostPoolMB,
        '--weights-disk-tier': plan.diskMB ? true : null,
        ...(plan.offloadLayers ? { '--placement': 'layer_offload' } : args['--placement'] === 'layer_offload' ? { '--placement': null } : {})
      }
    : { ...inVram(), ...towerChange }
  const applied = Object.entries(poolChanges).every(([k, v]) => (v === null ? args[k] === undefined : args[k] === v))

  const line = (key: string, text: React.ReactNode, changes: Record<string, unknown> | null, title: string) => (
    <div key={key} style={{ flexBasis: '100%', display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ flex: 1 }}>{text}</span>
      {changes && (
        <button type="button" className="vram-apply-btn" title={title} aria-label={title} disabled={disabled} onClick={() => apply(changes)}>
          <Check size={12} />
        </button>
      )}
    </div>
  )

  const lines: React.ReactNode[] = []
  if (refused) {
    lines.push(line('kv', <>This model takes {formats.join(' or ')} KV only: <strong>use {settings.kvType}</strong>.</>,
      { '--kv-cache-dtype': settings.kvType }, `Use ${settings.kvType}`))
  }
  if (plan.tooSmall) {
    lines.push(line('small', <strong>The parts that must stay in VRAM do not fit. Use a shorter context, fewer parallel sequences or more cards.</strong>, null, ''))
  } else if (plan.noRam) {
    lines.push(line('noram', <strong>About {gb(plan.spillMB)} of weights do not fit in VRAM, and there is not enough free RAM for a host pool.</strong>, null, ''))
  } else if (!needsPool) {
    lines.push(line('fits', <>
      <strong>Fits in VRAM</strong>{moves ? <> with the vision tower in {where}</> : null}: no host pool needed.
    </>, applied ? null : poolChanges, moves ? 'Move the vision tower' : 'Remove the host pool'))
  } else {
    lines.push(line('pool', <>
      <strong>Host pool {tokens(plan.hostPoolMB)} MiB{moves ? <>, vision tower to {where}</> : null}</strong>
      {plan.spillMB ? <>: about {gb(plan.spillMB)} of {gb(plan.weightsMB)} weights do not fit in VRAM</> : <> as a margin, VRAM is nearly full</>}
      {plan.offloadLayers && <>, with layer offload</>}
      {plan.diskMB > 0 && <>. RAM cannot take {gb(plan.diskMB)} of them: those are read from disk (slow)</>}
      {applied && <> (applied)</>}
    </>, applied ? null : poolChanges, pool ? 'Update the host pool' : 'Apply the host pool'))
  }
  if (plan.spillMB && plan.contextInVram >= 2048 && plan.contextInVram < plan.context && !isLocked('--max-model-len')) {
    lines.push(line('ctx', <>Context <strong>{tokens(plan.contextInVram)}</strong> keeps all weights in VRAM.</>,
      { ...inVram(), ...towerChange, '--max-model-len': plan.contextInVram }, 'Apply this context'))
  }
  if (plan.contextMax >= 1024 && plan.contextMax < plan.context && !isLocked('--max-model-len')) {
    lines.push(line('max', <>The KV cache holds at most <strong>{tokens(plan.contextMax)}</strong> tokens per request.</>,
      { ...towerChange, '--max-model-len': plan.contextMax }, 'Apply this context'))
  }
  if (plan.offloadLayers && settings.sequences !== 1 && !isLocked('--max-num-seqs') &&
      planRadiance(model, { ...settings, sequences: 1, tower }, hardware).spillMB < plan.spillMB) {
    lines.push(line('seqs', <>The KV cache is filled before layers: <strong>1 parallel sequence</strong> keeps more of the model in VRAM.</>,
      { '--max-num-seqs': 1 }, 'Apply 1 parallel sequence'))
  }
  if (plan.spillMB && tp === 1 && [2, 3, 4, 8].includes(cards) && !isLocked('--tp')) {
    lines.push(line('tp', <><strong>Split over {cards} cards</strong> to use all the VRAM.</>, { '--tp': cards }, `Use ${cards} cards`))
  }

  return (
    <div className="vram-info-banner">
      <Gauge size={13} />
      <span>{useFree ? 'Free VRAM' : 'VRAM'}: <strong>{gb(useFree ? vramInfo?.freeVRAMMB || 0 : card)}</strong>{tp > 1 ? ` x ${tp}` : ''}</span>
      <span>{useFree ? 'Free RAM' : 'RAM'}: <strong>{gb(hardware.ramFreeMB)}</strong></span>
      <span style={{ color: 'var(--text-muted)' }}>|</span>
      <span>W: {gb(plan.weightsMB)}</span>
      {plan.expertsMB > 0 && <span>Experts: {gb(plan.expertsMB)}</span>}
      <span title={`One request of ${tokens(plan.context)} tokens`}>KV: {gb(plan.kvMB)}</span>
      {plan.stateMB >= 100 && <span>State: {gb(plan.stateMB)}</span>}
      <span title="Working buffers, driver and desktop, per card">O: {gb(plan.overheadMB)}</span>
      {lines}
    </div>
  )
}
