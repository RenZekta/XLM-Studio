// Memory estimates for every model Strata runs, from what the model file says
// about itself: the tensor table of a GGUF (every shard) or the section table
// of a .strata pack, never a name. Three memory models exist and the family
// picks one:
//   Flash-Next (qwen, swift, coder, unsloth, gyro, nvfp4)  estimateStrataMemory
//   Hy4-Flash                                              hy4_fit.compute
//   Inkling-2-Mini                                         inkling_fit.compute
// The last two are ports of Strata's own planners for one card and the default
// launch (no helper GPUs, no unified memory, no display reserve); strata-verify.js
// runs them next to the Python of a cloned Strata and compares the placements.

import {
  STRATA_FLASH_FAMILIES, STRATA_OWN_PATH_FAMILIES, STRATA_VARIANTS, estimateStrataMemory,
  type StrataMemoryEstimate, type StrataWeights
} from './strata'

const GIB_TO_GB = 1.073741824
const gb = (bytes: number) => bytes / 1e9

// Python's round(); a tie is the only place toFixed differs, and a tie needs a
// value that is exact in binary.
const pyRound = (x: number, n: number) => Number(x.toFixed(n))

// ---------------------------------------------------------------------------
// Hy4-Flash (strata_control/hy4_fit.py)
// ---------------------------------------------------------------------------

export const HY4 = {
  nonExpertGb: 2.00, osReserveGb: 5.10, hotEngramGb: 0.90, visionGb: 0.934,
  authorContext: 20480, kvGbPerToken: 34.7e-6, hostPinHeadroomGb: 3.8, nearResidentGb: 5.0,
  engineIdxB: 12 * 512 + 12 * 64, kvbGb: 0.03, cublasGb: 0.08, embedHostGb: 0.38, marginGb: 0.32, denseExtraGb: 0.12
}

interface Hy4Plan { trunkGb: number; reserveGb: number; hostNeedGb: number }

// engine_plan: HY4-CUDA's plan_memory for a context on a discrete card.
export function hy4EnginePlan(vramGib: number, n: number, denseGb: number): Hy4Plan {
  const tot = vramGib * GIB_TO_GB
  const hostEmbed = vramGib < 48
  const trunk = denseGb + HY4.denseExtraGb - (hostEmbed && denseGb > 0.5 ? HY4.embedHostGb : 0)
  const kvRowB = 1152
  const perPos = 12 * kvRowB + HY4.engineIdxB
  const initSlots = vramGib < 48 && n > 16384 ? 16384 : n
  const kvInitGb = Math.floor((initSlots + 8 + 15) / 16) * 16 * perPos / 1e9
  const estWork = (c: number) => {
    const arena = Math.max(2 * c * 16384 * 4, c * 16 * 1536 * 6) / 1e9
    return arena + c * 0.195e6 / 1e9 + 0.22 + 30 * (512 + c) * kvRowB / 1e9
  }
  let chunk = tot >= 44 ? (n >= 8192 ? 8192 : 4096) : tot >= 15 ? 4096 : tot >= 11.5 ? 2048 : 1024
  const workCap = tot >= 15 ? 0.22 : 0.16
  while (chunk > 256 && estWork(chunk) > workCap * tot) chunk = Math.floor(chunk / 2)
  while (chunk > 256 && trunk + estWork(chunk) + kvInitGb + HY4.kvbGb + HY4.cublasGb + 0.55 > tot) chunk = Math.floor(chunk / 2)
  const work = estWork(chunk)
  const slots = Math.floor((n + 8 + 15) / 16) * 16
  const rows = 12 * slots * kvRowB / 1e9
  const pivg = (12 * n * 512 + 12 * (Math.floor(n / 4) + 8) * 256) / 1e9
  let mask = trunk + work + pivg + rows + HY4.kvbGb + HY4.cublasGb + 0.35 > tot ? 1 : 0
  let devPos = 0
  if (mask & 1) {
    const avail = tot - trunk - work - HY4.kvbGb - HY4.cublasGb - 0.35
    const dp = avail > 0 ? Math.floor(Math.trunc(avail * 1e9 / perPos) / 1024) * 1024 : 0
    if (dp >= 4096 && dp < n) { mask &= ~1; devPos = dp }
  }
  const hostKv = (mask & 1) || devPos ? rows + (devPos ? pivg : 0) : 0
  const hostNeed = hostKv > 0 ? hostKv + HY4.marginGb : 0
  const kvRes = mask & 1 ? 0 : initSlots < n ? kvInitGb : devPos ? devPos * perPos / 1e9 : rows + pivg
  const pfRes = mask !== 0 || tot >= 64 ? 0 : tot >= 21.5 ? 0.82 : tot >= 14.5 ? 0.56 : tot >= 10 ? 0.34 : 0.22
  const margin = tot < 14.5 ? HY4.marginGb : 0.45
  const reserve = work + kvRes + HY4.kvbGb + HY4.cublasGb + pfRes + margin
  return { trunkGb: pyRound(trunk, 2), reserveGb: pyRound(reserve, 3), hostNeedGb: pyRound(hostNeed, 3) }
}

export interface Placement { vramGb: number; ramGb: number; ssdGb: number; hostKvGb: number }

// compute(): where the expert bodies go on a card of vramGib and ramGib of RAM.
export function hy4Place(denseGb: number, bodiesGb: number, vramGib: number, ramGib: number, ctx: number, vision: boolean): Placement {
  let primaryRoom: number
  let host = 0
  if (ctx > HY4.authorContext && vramGib > 0) {
    const plan = hy4EnginePlan(vramGib, ctx, denseGb)
    primaryRoom = Math.max(0, vramGib * GIB_TO_GB - plan.trunkGb - plan.reserveGb)
    host = plan.hostNeedGb
  } else {
    primaryRoom = Math.max(0, vramGib * GIB_TO_GB - denseGb - HY4.nonExpertGb - Math.max(0, ctx - HY4.authorContext) * HY4.kvGbPerToken)
  }
  const ramRoom = Math.max(0, ramGib * GIB_TO_GB - HY4.osReserveGb - HY4.hotEngramGb - (vision ? HY4.visionGb : 0) - (host > 0 ? host + HY4.hostPinHeadroomGb : 0))
  const inVram = Math.min(bodiesGb, primaryRoom)
  const inRam = Math.min(bodiesGb - inVram, ramRoom)
  const onSsd = Math.max(0, bodiesGb - inVram - inRam)
  return { vramGb: pyRound(inVram, 2), ramGb: pyRound(inRam, 2), ssdGb: pyRound(onSsd, 2), hostKvGb: host }
}

// ---------------------------------------------------------------------------
// Inkling-2-Mini (strata_control/inkling_fit.py)
// ---------------------------------------------------------------------------

export const INKLING = {
  vramDriverGb: 1.30, hybridWorkspaceGb: 0.85, kvGrowFactor: 1.60, hipKvWindowTokens: 32768,
  dsparkBaseGb: 0.11, dsparkKvBytesPerTok: 4096, dsparkKvBytesPerTokSycl: 12288, osReserveGb: 4.50,
  vramSafetyGb: 0.30, kvCardHeadroomGb: 0.50, visionGb: 0.637, nearResidentGb: 2.0,
  globalKvFp16: 32768, globalKvFp8: 16384, swaFp16: 0.172, swaFp8: 0.088, slotWorkspaceExtraGb: 0.54,
  maxParallel: 64, denseGgufGb: 2.45, nExpertsTotal: 3072, expertBodyOverheadBytes: 2304 + 32
}

// ggml type -> [elements per block, bytes per block] (GGUF_TYPE_ELEMS_BYTES)
const TYPE_BLOCKS: Record<string, [number, number]> = {
  F32: [1, 4], F16: [1, 2], BF16: [1, 2], Q4_0: [32, 18], Q4_1: [32, 20], Q5_0: [32, 22], Q5_1: [32, 24], Q8_0: [32, 34],
  Q2_K: [256, 84], Q3_K: [256, 110], Q4_K: [256, 144], Q5_K: [256, 176], Q6_K: [256, 210], Q8_K: [256, 292],
  IQ1_S: [256, 50], IQ1_M: [256, 56], IQ2_XXS: [256, 66], IQ2_XS: [256, 74], IQ2_S: [256, 82], IQ3_XXS: [256, 98],
  IQ3_S: [256, 110], IQ4_NL: [32, 18], IQ4_XS: [256, 136], MXFP4: [32, 17], NVFP4: [64, 36], Q2_0: [64, 18]
}
const SK_BYTES_PER_256: Record<string, number> = { S4_K: 134, S6_K: 198, S8_K: 262 }
const SK_CODE_OF_TYPE: Record<string, string[]> = { S8_K: ['F32', 'F16', 'Q8_0', 'Q8_1', 'Q8_K', 'BF16'], S6_K: ['Q5_0', 'Q5_1', 'Q5_K', 'Q6_K'] }
const TRANSCODE_BACKENDS = ['hip', 'sycl', 'metal']

function convertedBytesPerElement(type: string): number {
  if (type === 'NVFP4') return TYPE_BLOCKS.NVFP4[1] / TYPE_BLOCKS.NVFP4[0]
  for (const [code, types] of Object.entries(SK_CODE_OF_TYPE)) if (types.includes(type)) return SK_BYTES_PER_256[code] / 256
  return SK_BYTES_PER_256.S4_K / 256
}

// bodies_gb_for for a file of any build: the bytes of its routed experts, or,
// where the backend converts GGUF experts at load, their converted size. A type
// this table does not know (and a pack, which has no types) keeps the file's size.
export function inklingBodiesGb(w: StrataWeights, backend: string | null): number {
  const native = gb(w.expertBytes)
  const byType = w.expertByType
  if (w.source !== 'gguf' || !byType || !TRANSCODE_BACKENDS.includes(backend ?? '')) return native
  let dst = 0
  for (const [t, bytes] of Object.entries(byType)) {
    const block = TYPE_BLOCKS[t]
    if (!block) return native
    dst += bytes * block[0] / block[1] * convertedBytesPerElement(t)
  }
  return gb(dst + INKLING.nExpertsTotal * INKLING.expertBodyOverheadBytes)
}

const fullCtxSlots = (backend: string | null) => backend === 'sycl'
const clampSlots = (p: number) => Math.max(1, Math.min(INKLING.maxParallel, Math.trunc(p || 1)))
const clampCtx = (c: number) => Math.max(1024, Math.trunc(c))

function dsparkGb(ctx: number, enabled: boolean, parallel: number, backend: string | null): number {
  if (!enabled) return 0
  const n = clampCtx(ctx)
  if (fullCtxSlots(backend)) return pyRound(INKLING.dsparkBaseGb + clampSlots(parallel) * n * INKLING.dsparkKvBytesPerTokSycl / 1e9, 3)
  return pyRound(INKLING.dsparkBaseGb + n * INKLING.dsparkKvBytesPerTok / 1e9, 3)
}

export function inklingKvCacheGb(ctx: number, parallel: number, fp8: boolean, backend: string | null): number {
  const n = clampCtx(ctx)
  const slots = clampSlots(parallel)
  if (fullCtxSlots(backend)) return pyRound(slots * (n * INKLING.globalKvFp16 / 1e9 + INKLING.swaFp16), 3)
  if (fp8 || slots >= 16) return pyRound(slots * ((slots >= 16 ? Math.min(n, 4096) : n) * INKLING.globalKvFp8 / 1e9 + INKLING.swaFp8), 3)
  return pyRound(slots * (n * INKLING.globalKvFp16 / 1e9 + INKLING.swaFp16), 3)
}

function autoFp8Kv(vramGib: number, parallel: number, kvOffload: string, backend: string | null): boolean {
  if (fullCtxSlots(backend)) return false
  if (clampSlots(parallel) >= 16) return true
  if (kvOffload === 'off') return vramGib > 0 && vramGib <= 13
  return false
}

function globalKvGb(ctx: number, parallel: number, fp8: boolean, backend: string | null): number {
  const n = clampCtx(ctx)
  const slots = clampSlots(parallel)
  if (fullCtxSlots(backend)) return pyRound(slots * n * INKLING.globalKvFp16 / 1e9, 3)
  if (fp8 || slots >= 16) return pyRound(slots * (slots >= 16 ? Math.min(n, 4096) : n) * INKLING.globalKvFp8 / 1e9, 3)
  return pyRound(slots * n * INKLING.globalKvFp16 / 1e9, 3)
}

function globalKvTotalGb(ctx: number, parallel: number, fp8: boolean): number {
  const slots = clampSlots(parallel)
  return pyRound(slots * clampCtx(ctx) * (fp8 || slots >= 16 ? INKLING.globalKvFp8 : INKLING.globalKvFp16) / 1e9, 3)
}

function swaSconvGb(parallel: number, fp8: boolean, backend: string | null): number {
  const slots = clampSlots(parallel)
  const fixed = fullCtxSlots(backend) ? INKLING.swaFp16 : fp8 || slots >= 16 ? INKLING.swaFp8 : INKLING.swaFp16
  return pyRound(slots * fixed, 3)
}

interface NonExpertOpts { vision: boolean; dspark: boolean; fp8: boolean; hybrid: boolean; hostKv: boolean; backend: string | null }

function inklingNonExpertGb(ctx: number, parallel: number, o: NonExpertOpts): number {
  const slots = clampSlots(parallel)
  const kvCtx = o.backend === 'hip' ? Math.min(clampCtx(ctx), INKLING.hipKvWindowTokens) : ctx
  let kvVram: number
  if (o.hostKv) kvVram = swaSconvGb(parallel, o.fp8, o.backend)
  else {
    const grow = fullCtxSlots(o.backend) ? 1 : INKLING.kvGrowFactor
    kvVram = pyRound(globalKvGb(kvCtx, parallel, o.fp8, o.backend) * grow + swaSconvGb(parallel, o.fp8, o.backend), 3)
  }
  return pyRound(
    INKLING.vramDriverGb + (o.hybrid ? INKLING.hybridWorkspaceGb : 0) + (slots >= 8 ? INKLING.slotWorkspaceExtraGb : 0) +
    dsparkGb(kvCtx, o.dspark, parallel, o.backend) + kvVram + (o.vision ? INKLING.visionGb : 0), 3)
}

export interface InklingInput {
  denseGb: number
  bodiesGb: number
  vramGib: number
  ramGib: number
  ctx: number
  vision: boolean
  parallel: number
  dspark: boolean
  backend: string | null
  // null: the planner's own choice; true / false: the caller's (HIP only).
  fp8Kv: boolean | null
}

export interface InklingPlacement extends Placement { kvDtype: 'fp8' | 'fp16'; fullVram: boolean; kvFits: boolean }

// compute() with the default KV offload ('auto'), one card, no display reserve.
export function inklingPlace(i: InklingInput): InklingPlacement {
  const backend = i.backend
  const vramGb = Math.max(0, i.vramGib * GIB_TO_GB - (i.vramGib > 0 ? INKLING.vramSafetyGb : 0))
  const ramGb = i.ramGib * GIB_TO_GB
  // The template has no --kv-offload flag, so the planner's default applies; the
  // 'on' / 'off' branches below stay because they are part of the rule.
  const offload: string = 'auto'
  const supportsHostKv = backend !== 'hip' && backend !== 'sycl'
  const effective: string = supportsHostKv ? offload : 'off'
  let fp8 = i.fp8Kv
  if (fp8 === null) fp8 = autoFp8Kv(i.vramGib, i.parallel, effective, backend)
  else if (fullCtxSlots(backend)) fp8 = false
  const kvDtype = fp8 ? 'fp8' : 'fp16'
  const dense = i.denseGb
  const bodies = i.bodiesGb
  const visionInVram = i.vision && i.vramGib > 12.5
  const globKv = supportsHostKv ? globalKvTotalGb(i.ctx, i.parallel, fp8) : globalKvGb(i.ctx, i.parallel, fp8, backend)
  const ramAvail = Math.max(0, ramGb - INKLING.osReserveGb - (i.vision ? INKLING.visionGb : 0))
  const ne = (hybrid: boolean, hostKv: boolean, parallel = i.parallel) =>
    inklingNonExpertGb(i.ctx, parallel, { vision: visionInVram, dspark: i.dspark, fp8, hybrid, hostKv, backend })

  // 1. every expert in the card, the K/V in the card
  const fullNeed = dense + bodies + ne(false, false)
  const kvHeadroom = backend === 'cuda' && effective === 'auto' && globKv > 1.0 ? INKLING.kvCardHeadroomGb : 0
  if (vramGb > 0 && effective !== 'on' && fullNeed + kvHeadroom <= vramGb) {
    return { vramGb: pyRound(bodies, 2), ramGb: 0, ssdGb: 0, hostKvGb: 0, kvDtype, fullVram: true, kvFits: true }
  }
  // 2. every expert in the card, the K/V in mapped host RAM
  const canOffload = supportsHostKv && effective !== 'off' && ramAvail >= globKv
  const autoOffloadFull = canOffload && (effective === 'on' || i.vramGib <= 13 || backend === 'cuda')
  if (vramGb > 0 && autoOffloadFull && dense + bodies + ne(false, true) <= vramGb) {
    return { vramGb: pyRound(bodies, 2), ramGb: 0, ssdGb: 0, hostKvGb: pyRound(globKv, 2), kvDtype, fullVram: true, kvFits: true }
  }
  // 3. hybrid: card, then RAM, then SSD
  const useHostKv = canOffload && (effective === 'on' || i.vramGib <= 13 || globKv > 1.5)
  const hostKvUsed = useHostKv ? globKv : 0
  const gpuRoom = Math.max(0, vramGb - dense - ne(true, useHostKv))
  const ramRoom = Math.max(0, ramAvail - hostKvUsed)
  const inVram = Math.min(bodies, gpuRoom)
  const inRam = Math.min(bodies - inVram, ramRoom)
  const onSsd = Math.max(0, bodies - inVram - inRam)
  let kvFits = true
  if (vramGb > 0) {
    const base = ne(true, true, 1)
    const slotExtra = Math.max(0, ne(true, true) - base)
    const kvInCard = useHostKv ? 0 : ne(true, false) - ne(true, true)
    const room = vramGb - dense - base
    kvFits = !useHostKv || slotExtra > 0 ? room - slotExtra - kvInCard >= 0 : true
  }
  return { vramGb: pyRound(inVram, 2), ramGb: pyRound(inRam, 2), ssdGb: pyRound(onSsd, 2), hostKvGb: pyRound(hostKvUsed, 2), kvDtype, fullVram: false, kvFits }
}

// ---------------------------------------------------------------------------
// One entry point
// ---------------------------------------------------------------------------

export interface StrataMemoryRequest {
  family?: string | null
  variant?: string | null
  // From the model file; null when there is none or it is not complete.
  weights?: StrataWeights | null
  context: number
  kv?: string | null
  kvStreaming?: string | null
  lowRam?: string | null
  reserveMib?: number | null
  // Where the picture reader runs: Hy4-Flash and Inkling count it in RAM and
  // read only whether images are on; Flash-Next counts it in VRAM when 'gpu'.
  vision: 'none' | 'cpu' | 'gpu'
  parallel?: number
  drafter?: string | null
  backend?: string | null
  vramGb: number
  ramGb: number
  ramTotalGb?: number
}

// Which memory model a family and a file call for; null when none is known to
// fit, which is not the same as a model that needs no memory.
export function strataMemoryKind(family: string | null | undefined, variant: string | null | undefined, weights: StrataWeights | null | undefined): StrataMemoryEstimate['kind'] | null {
  const fam = (family ?? '').toLowerCase()
  if (fam === 'hy4-flash') return weights?.source === 'pack' ? 'hy4-flash' : null
  if (fam === 'inkling-2-mini') return weights && weights.expertBytes > 0 ? 'inkling-2-mini' : null
  if (STRATA_OWN_PATH_FAMILIES.includes(fam)) return null
  if (variant && STRATA_VARIANTS[variant]) return 'flash-next'
  if (STRATA_FLASH_FAMILIES.includes(fam) && weights?.source === 'gguf' && weights.expertBytes > 0) return 'flash-next'
  return null
}

export function estimateStrataMemoryFor(r: StrataMemoryRequest): StrataMemoryEstimate | null {
  const kind = strataMemoryKind(r.family, r.variant, r.weights)
  if (!kind) return null
  const w = r.weights ?? null
  if (kind === 'flash-next') {
    return estimateStrataMemory({
      variant: r.variant, arenaGb: w && w.source === 'gguf' ? gb(w.expertBytes) : null, context: r.context, kv: r.kv,
      vision: r.vision === 'gpu', kvStreaming: r.kvStreaming, lowRam: r.lowRam, reserveMib: r.reserveMib,
      vramGb: r.vramGb, ramGb: r.ramGb, ramTotalGb: r.ramTotalGb
    })
  }
  if (!w) return null
  const images = r.vision !== 'none'
  if (kind === 'hy4-flash') {
    // Section 1 is the engine's trunk, which is denseExtraGb more than the dense_gb the planner starts from.
    const denseGb = Math.max(0, gb(w.denseBytes) - HY4.denseExtraGb)
    const bodiesGb = gb(w.expertBytes)
    const p = hy4Place(denseGb, bodiesGb, r.vramGb, r.ramGb, r.context, images)
    return placed(kind, bodiesGb, p, r.context, r.context * HY4.kvGbPerToken, HY4.nearResidentGb, true)
  }
  const backend = (r.backend ?? '').toLowerCase() || null
  const fp8 = backend === 'hip' ? (['fp8', 'k8v8', 'k8v4'].includes(r.kv ?? '') ? true : r.kv === 'fp16' ? false : null) : null
  const denseGb = w.source === 'pack' ? gb(w.denseBytes) : INKLING.denseGgufGb
  const bodiesGb = inklingBodiesGb(w, backend)
  const p = inklingPlace({
    denseGb, bodiesGb, vramGib: r.vramGb, ramGib: r.ramGb, ctx: r.context, vision: images,
    parallel: r.parallel ?? 1, dspark: (r.drafter ?? 'auto') !== 'off', backend, fp8Kv: fp8
  })
  const fp8Used = p.kvDtype === 'fp8'
  return placed(kind, bodiesGb, p, r.context, inklingKvCacheGb(r.context, r.parallel ?? 1, fp8Used, backend), INKLING.nearResidentGb, p.kvFits)
}

function placed(kind: StrataMemoryEstimate['kind'], bodiesGb: number, p: Placement, ctx: number, kvGb: number, nearGb: number, startable: boolean): StrataMemoryEstimate {
  return {
    kind,
    source: 'file',
    kvBytesPerToken: ctx > 0 ? kvGb * 1e9 / ctx : 0,
    kvGb,
    kvInRam: p.hostKvGb > 0,
    arenaGb: bodiesGb,
    expertCacheGb: p.vramGb,
    gpuShare: bodiesGb > 0 ? p.vramGb / bodiesGb : 0,
    lowRam: false,
    ramNeedGb: p.ramGb + p.hostKvGb,
    fitsRam: p.ssdGb <= 0.05,
    ssdGb: p.ssdGb,
    hostKvGb: p.hostKvGb,
    budget: false,
    expertRamGb: p.ramGb,
    nearResidentGb: nearGb,
    startable
  }
}
