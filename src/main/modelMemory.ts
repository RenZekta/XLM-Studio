import { readFileSync, writeFileSync } from 'fs'

// Whether another model fits beside the ones loaded. A load is measured (free memory before and after)
// and remembered; until then the need is estimated from the model's files and context.

export interface MemoryModel {
  // Changes when the Template launches differently, which makes an old measurement void.
  signature: string
  // Bytes of the weights with their projector and draft model; 0 when unknown.
  weightsBytes: number
  contextSize: number
  cpuOnly: boolean
  // False for an engine whose use cannot be told from its files (Strata streams them).
  estimable: boolean
  metadata?: { blockCount?: number | null; headCount?: number | null; headCountKv?: number | null; keyLength?: number | null; hiddenSize?: number | null } | null
}

export interface MachineMemory {
  // Null on a machine whose graphics memory is the system memory, or with no GPU.
  vram: { freeMB: number; totalMB: number } | null
  ram: { freeMB: number; totalMB: number }
}

export interface Need { vramMB: number; ramMB: number }
type Tier = 'vram' | 'ram'

const MB = 1024 * 1024
const OVERHEAD_MB = 512
const margin = (totalMB: number) => Math.max(512, totalMB * 0.05)

export function estimateNeed(m: MemoryModel, measured: Need | null): Need | null {
  const weights = m.weightsBytes / MB
  if (!measured && (!m.estimable || !weights)) return null
  const md = m.metadata
  const headDim = md?.keyLength ?? (md?.hiddenSize && md.headCount ? md.hiddenSize / md.headCount : null)
  const kv = md?.blockCount && md.headCountKv && headDim
    ? md.blockCount * m.contextSize * md.headCountKv * headDim * 2 * 2 / MB
    : weights * 0.15
  const estimate = Math.round(weights + kv + OVERHEAD_MB)
  // Memory-mapped weights do not show as used RAM, and a load that was short of VRAM shows too little.
  if (m.cpuOnly) return { vramMB: 0, ramMB: Math.max(estimate, measured?.ramMB ?? 0) }
  return { vramMB: Math.max(measured?.vramMB ?? estimate, Math.round(weights)), ramMB: measured?.ramMB ?? OVERHEAD_MB }
}

export function fitsIn(need: Need | null, machine: MachineMemory): { ok: true } | { ok: false; short: Tier } {
  if (!machine.vram) {
    const free = machine.ram.freeMB - margin(machine.ram.totalMB)
    return need && need.vramMB + need.ramMB <= free ? { ok: true } : { ok: false, short: 'ram' }
  }
  if (!need) return { ok: false, short: 'vram' }
  if (need.vramMB > 0 && need.vramMB > machine.vram.freeMB - margin(machine.vram.totalMB)) return { ok: false, short: 'vram' }
  if (need.ramMB > machine.ram.freeMB - margin(machine.ram.totalMB)) return { ok: false, short: 'ram' }
  return { ok: true }
}

export function createModelMemory(o: {
  storePath: string
  machine: () => Promise<MachineMemory>
  describe: (templateId: string) => Promise<MemoryModel | null>
}) {
  let store: Record<string, Need & { signature: string }> = {}
  try { store = JSON.parse(readFileSync(o.storePath, 'utf-8')) } catch { /* nothing measured yet */ }
  // What each loaded model was taken to need, so eviction knows which memory it frees.
  const loaded = new Map<string, { need: Need | null; unified: boolean }>()
  // Moves when anything starts or stops; a measurement that saw it move twice is void.
  let events = 0

  async function needOf(id: string): Promise<Need | null> {
    const m = await o.describe(id)
    if (!m) return null
    const known = store[id]?.signature === m.signature ? store[id] : null
    return estimateNeed(m, known)
  }

  return {
    async fits(id: string): Promise<{ ok: true } | { ok: false; short: Tier }> {
      return fitsIn(await needOf(id), await o.machine())
    },
    uses(id: string, tier: Tier): boolean {
      const m = loaded.get(id)
      if (!m?.need) return true
      if (tier === 'vram') return m.need.vramMB > 0
      return m.unified || m.need.ramMB > OVERHEAD_MB
    },
    // Called as a model starts. The returned function is called once it is ready.
    async loading(id: string): Promise<() => Promise<void>> {
      const mine = ++events
      const [before, need] = await Promise.all([o.machine(), needOf(id)])
      loaded.set(id, { need, unified: !before.vram })
      return async () => {
        const after = await o.machine()
        const m = await o.describe(id)
        if (events !== mine || !m || !loaded.has(id)) return
        const measured = {
          vramMB: before.vram && after.vram ? Math.max(0, before.vram.freeMB - after.vram.freeMB) : 0,
          ramMB: Math.max(0, before.ram.freeMB - after.ram.freeMB)
        }
        // A GPU model that moved nothing was not measured (no live VRAM reading on this system).
        if (before.vram && !m.cpuOnly && measured.vramMB < 100) return
        store[id] = { ...measured, signature: m.signature }
        loaded.set(id, { need: estimateNeed(m, measured), unified: !before.vram })
        try { writeFileSync(o.storePath, JSON.stringify(store, null, 2)) } catch { /* measured again next time */ }
      }
    },
    stopped(id: string): void {
      events++
      loaded.delete(id)
    }
  }
}
