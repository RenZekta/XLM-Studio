// What a Radiance model needs, read from its weight table, and the settings that make it fit.
// The arithmetic follows Radiance 2.14: weight classes and expert floors (core/place/planner.cpp),
// the per-card budget (core/mem/vram_budget.cpp) and the pinned host pool. It is an estimate.

export interface RadWeight { name: string; bytes: number; layer: number; expert: number }

export interface RadianceModel {
  // Bytes, over the whole model.
  trunk: number       // weights that stay on the cards
  embedding: number   // token table that may live in RAM (the output head is separate)
  tables: number      // n-gram tables, kept off the cards
  tower: number       // vision and audio encoders
  drafter: number
  experts: number     // routed experts
  draftExperts: number // the drafter's own routed experts
  expertUnit: number  // largest single expert
  expertSpare: number // slab slots held beside the residents
  layerMax: number    // largest layer outside the experts
  layers: number
  // Shape.
  kvElems: number     // KV cache values per token, all attention layers
  kvVectors: number   // head vectors per token, each with its own scale in the narrow formats
  stateBytes: number  // recurrent state of one sequence at f32
  snapshotBytes: number // one saved copy of it, held in pinned RAM
  sparse: number      // sparse-attention layers, whose cache rows have fixed sizes
  sparseDraft: number // the same in the drafter
  arch: string
  embd: number
  vocab: number
  expertsUsed: number
  expertFf: number
  contextTrain: number
}

// The KV formats an architecture's plugin takes; the others serve bf16 and int8.
export function kvTypes(arch: string): string[] {
  if (arch === 'mistrallarge5' || arch === 'deepseek41') return ['bf16', 'fp8']
  if (arch === 'raon1mini') return ['bf16']
  if (arch === 'ernie55') return ['bf16', 'i8']
  if (arch === 'glm5next') return ['bf16', 'fp8', 'i8', 'i6r']
  return ['bf16', 'i8', 'i6r', 'i4r']
}

// Slots the expert slab holds beyond its residents (shadow swaps and the prefill ring).
const SPARE_SLOTS = 34

const MiB = 1024 * 1024

// Reading weights from disk still stages them through the pool (read windows and expert slots).
const DISK_STAGING_MB = 512

export function summarizeRadiance(weights: RadWeight[], meta: Record<string, string | number>, arch = ''): RadianceModel {
  // .rad keeps Radiance's own key names, a GGUF prefixes them with its architecture.
  const num = (...names: string[]) => {
    for (const name of names) {
      const hit = meta[name] ?? Object.entries(meta).find(([k]) => k.endsWith(`.${name}`))?.[1]
      // A converter copies config.json values as text.
      if (Number(hit) > 0) return Number(hit)
    }
    return 0
  }
  const layers = num('n_layers', 'block_count')
  const embd = num('n_embd', 'embedding_length', 'hidden_size')
  const heads = num('n_head', 'attention.head_count', 'num_attention_heads')
  const headsKv = num('n_head_kv', 'attention.head_count_kv', 'num_key_value_heads') || heads
  const dimK = num('head_dim', 'attention.key_length') || (heads ? embd / heads : 0)
  const dimV = num('attention.value_length') || dimK
  const experts = num('n_expert', 'expert_count', 'num_experts')

  const out: RadianceModel = {
    trunk: 0, embedding: 0, tables: 0, tower: 0, drafter: 0, experts: 0, draftExperts: 0, expertUnit: 0, expertSpare: 0, layerMax: 0, layers,
    kvElems: 0, kvVectors: 0, stateBytes: 0, snapshotBytes: 0, sparse: 0, sparseDraft: 0, arch, embd, vocab: num('n_vocab', 'vocab_size'),
    expertsUsed: num('n_expert_used', 'expert_used_count', 'num_experts_per_tok'),
    expertFf: num('expert_feed_forward_length', 'moe_intermediate_size', 'n_ff'),
    contextTrain: num('n_ctx_train', 'context_length', 'max_position_embeddings')
  }
  const separateHead = weights.some(w => /^(output|lm_head)\.weight$/.test(w.name))
  const units = new Map<string, number>()
  const perLayer = new Map<number, number>()
  const attention = new Set<number>()
  const recurrent = new Set<number>()
  const sparse = new Set<number>()
  const sparseDraft = new Set<number>()
  const gdpHeads = num('gdp.n_qk_heads')

  for (const w of weights) {
    const named = /^(?:blk|model\.layers)\.(\d+)\./.exec(w.name)
    const layer = w.layer >= 0 ? w.layer : named ? Number(named[1]) : -1
    if (/^(v|a|mm|aenc|aud|venc|vit|vae)\./.test(w.name) || /visual|vision_tower|audio_tower/.test(w.name)) { out.tower += w.bytes; continue }
    if (/ple_ngram|engram_table|per_layer_token_embd/.test(w.name)) { out.tables += w.bytes; continue }
    const draft = /^(mtp|dflash|dspark|draft)/.test(w.name) || (layers > 0 && layer >= layers)
    // A .rad names each expert; a GGUF stacks a layer's experts in one tensor.
    const routed = w.expert >= 0 || /_exps(\.|$)/.test(w.name)
    if (/attn_idx_[qk]norm/.test(w.name)) (draft ? sparseDraft : sparse).add(layer)
    if (draft) {
      if (routed) out.draftExperts += w.bytes
      else out.drafter += w.bytes
      continue
    }
    if (/attn_(q|k|v|qkv|kv|qg|q_a|kv_a|q_b|kv_b)(\.|$)/.test(w.name)) attention.add(layer)
    else if (/\.ssm_/.test(w.name) || (gdpHeads && /\.attn_(read|write)/.test(w.name))) recurrent.add(layer)
    if (routed) {
      out.experts += w.bytes
      const key = w.expert >= 0 ? `${layer}:${w.expert}` : `${layer}:*`
      units.set(key, (units.get(key) ?? 0) + w.bytes)
      continue
    }
    if (separateHead && /^(token_embd|.*embed_tokens)\.weight$/.test(w.name)) { out.embedding += w.bytes; continue }
    out.trunk += w.bytes
    if (layer >= 0) perLayer.set(layer, (perLayer.get(layer) ?? 0) + w.bytes)
  }

  const sizes = new Set<number>()
  for (const [key, bytes] of units) sizes.add(key.endsWith('*') && experts > 0 ? Math.ceil(bytes / experts) : bytes)
  out.expertUnit = Math.max(0, ...sizes)
  // One stride of spare slots for each distinct expert size, sizes within 10% counted once.
  let last = 0
  for (const size of [...sizes].sort((a, b) => b - a)) {
    if (last && size > last * 0.9) continue
    out.expertSpare += SPARE_SLOTS * size
    last = size
  }
  out.expertSpare = Math.min(out.expertSpare, out.experts)
  out.layerMax = Math.max(0, ...perLayer.values())

  // Models with no recognised layer names get attention on every layer, the larger estimate.
  const attn = attention.size || (recurrent.size ? 0 : layers)
  const latent = num('attention.kv_lora_rank', 'kv_lora_rank')
  if (latent) {
    const rope = num('rope.dimension_count', 'qk_rope_head_dim')
    out.kvElems = attn * (latent + rope)
    out.kvVectors = attn
  } else {
    out.kvElems = attn * headsKv * (dimK + dimV)
    out.kvVectors = attn * headsKv * 2
  }

  const valueHeads = num('linear_num_value_heads', 'ssm.value_head_count', 'ssm.time_step_rank')
  const valueDim = num('linear_value_head_dim', 'ssm.value_head_dim')
  const keyDim = num('linear_key_head_dim', 'ssm.key_head_dim', 'ssm.state_size')
  const keyHeads = num('linear_num_key_heads', 'ssm.key_head_count', 'ssm.group_count') || valueHeads
  const conv = Math.max(0, num('linear_conv_kernel_dim', 'ssm.conv_kernel') - 1)
  const perRecurrent = valueHeads && valueDim && keyDim
    ? valueHeads * valueDim * keyDim * 4 + conv * (valueHeads * valueDim + 2 * keyHeads * keyDim) * 2
    : (num('ssm.inner_size') || 2 * embd) * ((num('ssm.state_size') || 16) * 4 + conv * 2)
  out.stateBytes = recurrent.size * perRecurrent
  out.snapshotBytes = out.stateBytes
  if (gdpHeads) {
    // Two state slots a sequence and a small convolution window; a snapshot keeps one of each.
    const slot = recurrent.size * gdpHeads * (num('gdp.v_head_dim') || 64) * (num('gdp.qk_head_dim') || 128) * 4
    out.stateBytes = slot * 2.25
    out.snapshotBytes = slot * 1.25
    out.sparse = sparse.size
    out.sparseDraft = sparseDraft.size
  }
  return out
}

export interface RadianceSettings {
  context: number        // 0: the model's training context
  kvType: string
  stateType: string
  sequences: number      // 0: Radiance's default
  batchTokens: number
  tp: number
  gpuMemoryMB: number
  gpuHeadroomMB: number
  hostHeadroomMB: number
  prefixCacheMB: number
  drafter: boolean
  snapshots: number      // saved recurrent states; negative: automatic
  tower: string          // 'vram' | 'ram' | 'disk' | 'off'
  embeddingInVram: boolean
}

export interface RadianceHardware {
  cardMB: number
  cardFreeMB: number | null // null: plan for an idle card
  ramMB: number
  ramFreeMB: number | null
  // What the engine takes outside its own budget: queues, code objects, driver.
  runtimeMB?: number
  // The most the GPU driver lets be pinned (amdgpu's ttm.pages_limit).
  pinLimitMB?: number | null
}

export interface RadiancePlan {
  weightsMB: number     // everything the cards are offered, over all cards
  expertsMB: number
  kvMB: number          // one full context
  stateMB: number
  overheadMB: number    // per card
  roomMB: number        // left for weights on all cards beside one full context
  spillMB: number       // weights that do not fit on the cards
  hostPoolMB: number    // 0: none needed
  offloadLayers: boolean // a dense model: Radiance does not offload layers unless told to
  ramOtherMB: number    // pinned besides the pool
  ramLimitMB: number    // most the engine can pin
  diskMB: number        // what RAM cannot take either
  noRam: boolean        // not even the disk tier's staging buffers can be pinned
  tooSmall: boolean     // not even the parts that must stay on the cards fit
  context: number
  contextInVram: number // largest context that keeps every weight on the cards; 0: none
  contextMax: number    // largest context the cards can cache at all
}

export function kvBytesPerToken(model: RadianceModel, kvType: string, drafter = true): number {
  // Sparse attention: a core row and an index row per layer; the drafter's head stays bf16.
  if (model.sparse) return model.sparse * ((kvType === 'fp8' ? 528 : 1024) + 132) + (drafter ? model.sparseDraft * (1024 + 132) : 0)
  const bytes: Record<string, number> = { bf16: 2, i8: 1, fp8: 1, i6r: 0.75, i4r: 0.5 }
  const width = bytes[kvType] ?? 2
  return model.kvElems * width + (width < 2 ? model.kvVectors * 2 : 0)
}

export function planRadiance(model: RadianceModel, s: RadianceSettings, hw: RadianceHardware): RadiancePlan {
  const tp = Math.max(1, s.tp || 1)
  const sequences = s.sequences || 256
  const batch = s.batchTokens || 2048
  const context = s.context || model.contextTrain || 8192

  const tower = s.tower === 'vram' ? model.tower : 0
  const fixed = model.trunk + tower + (s.drafter ? model.drafter : 0) + (s.embeddingInVram ? model.embedding : 0)
  const experts = model.experts + (s.drafter ? model.draftExperts : 0)
  const moe = model.experts > 0
  const movable = moe ? experts + model.expertSpare + 2 * model.expertUnit : 0
  const weights = fixed + experts

  const arena = 16 * MiB + batch * (model.embd * 40 + model.expertsUsed * model.expertFf * 4.5) + sequences * model.vocab * 4
  const headroom = s.gpuHeadroomMB || 96
  const available = hw.cardFreeMB ?? hw.cardMB
  // Headroom is left of the card, an explicit VRAM claim replaces it.
  const claim = s.gpuMemoryMB > 0 ? Math.min(s.gpuMemoryMB, available) : available - headroom
  // Free VRAM already excludes the desktop; an idle card's total does not.
  const overheadMB = Math.ceil(arena / MiB) + 16 + (hw.runtimeMB ?? (hw.cardFreeMB === null ? 1536 : 600))
  const claimable = Math.max(0, claim - overheadMB) * MiB * tp

  const state = model.stateBytes * (s.stateType === 'f16' ? 0.5 : 1) * sequences
  const perToken = kvBytesPerToken(model, s.kvType, s.drafter)
  const kv = perToken * context
  const room = claimable - kv - state
  const margin = Math.max(1024 * MiB, claimable * 0.04)

  let spill = 0
  let pool = 0
  let offload = false
  if (moe) {
    // Experts move between the cards and the pool.
    if (weights > room) {
      spill = Math.max(0, fixed + movable - room)
      pool = Math.min(spill + margin, movable)
    } else if (room - weights < margin) {
      pool = Math.min(margin, movable)
    }
  } else if (weights > room) {
    // Offloading layers, the KV cache is filled first, up to every sequence at full length.
    offload = true
    const onCard = Math.max(0, claimable - state - perToken * context * sequences - 2 * model.layerMax)
    spill = Math.max(0, weights - onCard)
    pool = Math.min(spill + margin, weights + margin)
  }

  // Everything pinned beside the pool; the token table and a tower in RAM come on top of it.
  const snapshots = model.snapshotBytes > 0
    ? Math.min((s.snapshots >= 0 ? s.snapshots : 12 * sequences) * model.snapshotBytes, hw.ramMB * MiB / 8) : 0
  const ramOther = (s.embeddingInVram ? 0 : model.embedding) + (s.tower === 'ram' ? model.tower : 0) +
    s.prefixCacheMB * MiB + snapshots + 128 * MiB
  const ramTotal = hw.ramFreeMB ?? hw.ramMB
  const ramLimit = Math.max(0, Math.min(
    ramTotal - (s.hostHeadroomMB || 4096), hw.ramMB - hw.ramMB / 64 - 1536, hw.pinLimitMB || Infinity
  ))
  const step = 256
  const wanted = Math.ceil(pool / MiB / step) * step
  const usable = Math.max(0, Math.floor((ramLimit - ramOther / MiB) / step) * step)
  const needed = Math.ceil(spill / MiB)

  const kept = moe ? fixed : 2 * model.layerMax + (s.embeddingInVram ? model.embedding : 0)
  return {
    weightsMB: weights / MiB,
    expertsMB: experts / MiB,
    kvMB: kv / MiB,
    stateMB: state / MiB,
    overheadMB,
    roomMB: Math.max(0, room) / MiB,
    spillMB: needed,
    hostPoolMB: Math.min(wanted, usable),
    offloadLayers: offload,
    ramOtherMB: ramOther / MiB,
    ramLimitMB: ramLimit,
    diskMB: Math.max(0, needed - usable),
    noRam: needed > usable && usable < DISK_STAGING_MB,
    tooSmall: kept + state > claimable,
    context,
    contextInVram: perToken > 0 ? Math.max(0, Math.floor((claimable - state - weights) / perToken / 1024) * 1024) : 0,
    contextMax: perToken > 0 ? Math.max(0, Math.floor((claimable - state - kept) / perToken / 1024) * 1024) : 0
  }
}

const loads = (p: RadiancePlan) => !p.tooSmall && !p.noRam && p.contextMax >= p.context

// The plan to offer, with the vision tower moved off the card or to disk where that is what makes the
// model load or keeps its weights in RAM. Moving the tower is preferred to a shorter context.
export function recommendRadiance(model: RadianceModel, s: RadianceSettings, hw: RadianceHardware): { plan: RadiancePlan; tower: string } {
  let best = { plan: planRadiance(model, s, hw), tower: s.tower }
  if (!model.tower || s.tower === 'off') return best
  // In VRAM, the tower displaces experts that every token needs, so any spill is reason enough to move it.
  const crowded = s.tower === 'vram' && best.plan.spillMB > 0
  if (loads(best.plan) && !best.plan.diskMB && !crowded) return best
  for (const tower of ['ram', 'disk']) {
    if (tower === s.tower || (s.tower === 'disk' && tower === 'ram')) continue
    const plan = planRadiance(model, { ...s, tower }, hw)
    const a = [loads(plan) ? 1 : 0, -plan.diskMB]
    const b = [loads(best.plan) ? 1 : 0, -best.plan.diskMB]
    const better = a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]
    const leavesCard = best.tower === 'vram' && a[0] >= b[0] && a[1] >= b[1]
    if (better || leavesCard) best = { plan, tower }
  }
  return best
}
