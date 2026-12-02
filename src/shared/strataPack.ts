// .strata packs: Strata's own model container (Hy4-Flash, Inkling-2-Mini).
// The header and manifest are read the way Strata's strata_manifest.py reads
// them; strata-verify.js compares the constants marked "mirrors" with a cloned
// Strata. A pack always has a verdict of its own here, and the engine's check
// replaces it whenever the engine can make one (forks may run other packs).

import type { StrataVerdict, StrataWeights } from './strata'

export const STRATA_PACK_EXT = '.strata'

export function isStrataPackFile(path: string): boolean {
  return path.toLowerCase().endsWith(STRATA_PACK_EXT)
}

// A pack is a model, or a file that belongs to one: the picture reader
// (Vision) and Hy4-Flash's Engram shard. Strata tells them apart by the name.
export type StrataPackRole = 'model' | 'vision' | 'engram'

export function strataPackRole(name: string): StrataPackRole {
  const low = name.toLowerCase()
  if (low.includes('vision')) return 'vision'
  if (low.includes('engram')) return 'engram'
  return 'model'
}

// ---------------------------------------------------------------------------
// Header and manifest
// ---------------------------------------------------------------------------

const MAGIC = [0x53, 0x54, 0x52, 0x41, 0x54, 0x41, 0x00, 0x01]
const FRAME_BYTES = 4096
const SECTIONS = 6
const ENTRY_BYTES = 64
export const STRATA_MANIFEST_MAX = 64 * 1024 * 1024

export interface StrataPackHeader {
  layout: '4k' | '16k'
  section0: { offset: number; length: number }
  // All six sections, by index: 0 manifest, 1 dense trunk (and drafter), 2 Engram
  // seed, 3 expert directory, 4 expert bodies, 5 self-check.
  sections: Array<{ offset: number; length: number }>
}

interface Probe { off: number; len: number; id: number }

// The section table sits at 0x10 (4 KiB layout) or at 0x20 (16 KiB-aligned
// layout). Nothing in the header names the layout, so a table counts only when
// every id is its index and every live section is page-aligned, past the
// frame, inside the file and overlapping no other (tools/inkling_tokenizer.py
// _section0, the engine's own rule).
export function parseStrataPackHeader(frame: Uint8Array, fileSize: number): StrataPackHeader {
  if (frame.length < 0x20 + SECTIONS * ENTRY_BYTES + 32) throw new Error('the header frame is shorter than 4096 bytes')
  if (MAGIC.some((b, i) => frame[i] !== b)) throw new Error('the file does not begin with a STRATA v1.0/v1.1 header')
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const table = (base: number, page: number) => {
    const ents: Probe[] = []
    for (let i = 0; i < SECTIONS; i++) {
      const o = base + ENTRY_BYTES * i
      ents.push({ off: Number(view.getBigUint64(o, true)), len: Number(view.getBigUint64(o + 8, true)), id: view.getUint32(o + 48, true) })
    }
    const live = ents.map(e => ({ a: e.off, b: e.off + e.len })).filter((_, i) => ents[i].len > 0).sort((x, y) => x.a - y.a)
    const ids = ents.every((e, i) => e.id === i)
    const aligned = live.every(s => s.a % page === 0)
    const ranges = live.every(s => s.a >= FRAME_BYTES && (!fileSize || s.b <= fileSize)) && live.every((s, i) => i === 0 || s.a >= live[i - 1].b)
    return { ents, strict: live.length > 0 && ids && aligned && ranges }
  }
  const a = table(0x10, 4096)
  const b = table(0x20, 16384)
  if (a.strict && b.strict) throw new Error('the section table reads as both the 4 KiB and the 16 KiB layout')
  const chosen = b.strict ? b : a
  const { off, len } = chosen.ents[0]
  if (!len || off < FRAME_BYTES || (fileSize && off + len > fileSize)) throw new Error('no usable Section 0 in either section table')
  return { layout: b.strict ? '16k' : '4k', section0: { offset: off, length: len }, sections: chosen.ents.map(e => ({ offset: e.off, length: e.len })) }
}

// What a pack weighs, from the section table alone: Section 1 holds everything
// that is not an expert and Section 4 the expert bodies (the sizes Strata's own
// planners start from). Null for a file without both, such as a Vision pack.
export function strataPackWeights(header: StrataPackHeader): StrataWeights | null {
  const dense = header.sections[1]?.length ?? 0
  const experts = header.sections[4]?.length ?? 0
  return dense > 0 && experts > 0 ? { source: 'pack', denseBytes: dense, expertBytes: experts } : null
}

// Section 0 is compressed with zstd. Frames made of stored blocks need no
// decompressor; anything else needs one (zlib in current Node has it).
export class StrataNeedsZstd extends Error {}

export function decodeStoredZstdFrame(raw: Uint8Array): Uint8Array {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  if (raw.length < 6 || view.getUint32(0, true) !== 0xfd2fb528) throw new Error('Section 0 is not a zstd frame')
  const d = raw[4]
  const single = (d >> 5) & 1
  let pos = 5
  if (!single) pos += 1
  pos += [0, 1, 2, 4][d & 3]
  pos += [single ? 1 : 0, 2, 4, 8][d >> 6]
  const out: number[][] = []
  let total = 0
  for (;;) {
    if (pos + 3 > raw.length) throw new Error('Section 0 is cut short')
    const h = raw[pos] | (raw[pos + 1] << 8) | (raw[pos + 2] << 16)
    pos += 3
    const last = h & 1
    const kind = (h >> 1) & 3
    const size = h >> 3
    if (kind === 0) {
      out.push(Array.from(raw.subarray(pos, pos + size)))
      pos += size
    } else if (kind === 1) {
      out.push(new Array<number>(size).fill(raw[pos]))
      pos += 1
    } else {
      throw new StrataNeedsZstd('Section 0 is compressed')
    }
    total += size
    if (total > STRATA_MANIFEST_MAX) throw new Error('Section 0 is larger than Strata reads')
    if (last) return Uint8Array.from(out.flat())
  }
}

// ---------------------------------------------------------------------------
// Family and build
// ---------------------------------------------------------------------------

export const STRATA_PACK_FAMILIES = { inkling: 'inkling-2-mini', hy4: 'hy4-flash' } as const

const INKLING_WORDS = /inkling/
const HY4_WORDS = /hy[-_ ]?4|hy4|hunyuan/
// Without a readable manifest or a hint in the name: HY-4 Flash's smallest
// build is 62 GB and Inkling-2-Mini's largest 20 GB (mirrors strata_manifest.py).
const HY4_MIN_BYTES = 45e9
const INKLING_MAX_BYTES = 30e9

type Manifest = Record<string, any>

function asRecord(v: unknown): Manifest {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Manifest) : {}
}

// The family a manifest's own words name, null when it names none the engines run.
export function strataPackFamily(manifest: Manifest): string | null {
  const config = asRecord(manifest.config)
  const text = asRecord(config.text_config)
  const archs = Array.isArray(config.architectures) ? config.architectures : []
  const words = [manifest.arch, manifest.model_type, config.model_type, text.model_type, ...archs]
    .filter(v => v).map(v => String(v).toLowerCase()).join(' ')
  if (INKLING_WORDS.test(words)) return STRATA_PACK_FAMILIES.inkling
  if (HY4_WORDS.test(words)) return STRATA_PACK_FAMILIES.hy4
  return null
}

// The family when the manifest cannot be read: the name, else the size.
export function strataPackFamilyFromHints(name: string, size: number): string | null {
  const low = name.toLowerCase()
  if (INKLING_WORDS.test(low)) return STRATA_PACK_FAMILIES.inkling
  if (HY4_WORDS.test(low)) return STRATA_PACK_FAMILIES.hy4
  if (size >= HY4_MIN_BYTES) return STRATA_PACK_FAMILIES.hy4
  if (size > 0 && size <= INKLING_MAX_BYTES) return STRATA_PACK_FAMILIES.inkling
  return null
}

// The published Hy4-Flash packs, by size (mirrors hy4_family.FILES).
const HY4_BUILD_BYTES: Array<[string, number]> = [['SQ-64', 62030467072], ['SQ-96', 89577742336], ['SQ-128', 113654603776]]

// The build a pack stands for: the one its name says, else the nearest in
// size (Inkling: the thresholds of models.py _inkling_build_for_bytes).
export function strataPackBuild(family: string, name: string, bytes: number): { model: string; byName: boolean } {
  const low = name.toLowerCase()
  if (family === STRATA_PACK_FAMILIES.hy4) {
    const m = /sq[-_ ]?(64|96|128)(?!\d)/.exec(low)
    if (m) return { model: `SQ-${m[1]}`, byName: true }
    const near = [...HY4_BUILD_BYTES].sort((a, b) => Math.abs(a[1] - bytes) - Math.abs(b[1] - bytes))[0]
    return { model: near[0], byName: false }
  }
  const m = /sq(?:v2)?[-_ ]?(20|15|10)(?!\d)/.exec(low)
  if (m) return { model: `SQ-${m[1]}`, byName: true }
  return { model: bytes >= 17e9 ? 'SQ-20' : bytes >= 12e9 ? 'SQ-15' : 'SQ-10', byName: false }
}

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

export interface StrataPackFacts {
  name: string
  size: number
  // From the manifest when it could be read, else from hints (guessed).
  family: string | null
}

// What Strata's pack format alone says. Every engine reads a valid pack of a
// family it runs, so this is a supported file; whether this engine does run
// that family is for the engine's own check to say.
export function strataPackBaseline(p: StrataPackFacts): StrataVerdict {
  if (!p.family) {
    return { kind: 'unverified', detail: 'A .strata file whose family cannot be told; the engine checks it when it starts.' }
  }
  const { model, byName } = strataPackBuild(p.family, p.name, p.size)
  if (byName) return { kind: 'known', family: p.family, model, detail: `A Strata pack: ${p.family} / ${model}.` }
  return {
    kind: 'layout', family: p.family, model,
    detail: `A .strata pack of ${p.family} that is not a published build; it runs as a custom build of ${model}.`
  }
}

export interface StrataImportPlan {
  ok: boolean
  family: string | null
  model: string | null
  custom: boolean
  label: string | null
  message: string | null
  issue: string | null
  missingShards: boolean
}

// `strata.py models import FILE --plan --json`: the engine's own reading of a file.
export function parseStrataImportPlan(stdout: string): StrataImportPlan | null {
  const start = stdout.indexOf('{')
  if (start < 0) return null
  let root: Manifest
  try { root = JSON.parse(stdout.slice(start)) } catch { return null }
  if (typeof root.ok !== 'boolean') return null
  const plan = asRecord(root.plan)
  const cand = asRecord(plan.candidate_selection)
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const first = (v: unknown) => (Array.isArray(v) ? text(v[0]) : null)
  return {
    ok: root.ok,
    family: text(cand.family),
    model: text(cand.model),
    custom: cand.custom === true || plan.custom === true,
    label: text(cand.suggested_label),
    message: first(plan.messages),
    issue: first(plan.plain_issues) ?? first(plan.issues),
    missingShards: Array.isArray(plan.missing_shards) && plan.missing_shards.length > 0
  }
}

export function strataVerdictFromPlan(plan: StrataImportPlan): StrataVerdict {
  if (plan.ok && plan.family && plan.model) {
    if (!plan.custom) return { kind: 'known', family: plan.family, model: plan.model, detail: `A build the engine installs: ${plan.family} / ${plan.model}.` }
    return {
      kind: 'layout', family: plan.family, model: plan.model,
      detail: plan.message ?? `Not a published build; the engine runs it as a custom build of ${plan.family} / ${plan.model}.`
    }
  }
  if (plan.missingShards) return { kind: 'unverified', detail: 'Some files of this model are missing next to it, so it cannot be checked.' }
  return { kind: 'no', detail: plan.message ?? plan.issue ?? 'The engine cannot run this file.' }
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

export interface StrataPackMetadata {
  architecture: string | null
  modelName: string | null
  chatTemplate: string | null
  blockCount: number | null
  contextLength: number | null
  expertCount: number | null
  hiddenSize: number | null
  kvHeads: number | null
  headCount: number | null
}

function pick(sources: Manifest[], keys: string[]): number | null {
  for (const src of sources) {
    for (const k of keys) {
      const n = Number(src[k])
      if (Number.isFinite(n) && n > 0) return Math.floor(n)
    }
  }
  return null
}

export function strataPackMetadata(manifest: Manifest): StrataPackMetadata {
  const config = asRecord(manifest.config)
  const text = asRecord(config.text_config)
  const from = [text, config]
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null)
  return {
    architecture: str(manifest.arch) ?? str(config.model_type) ?? str(text.model_type),
    modelName: str(manifest.name) ?? str(manifest.model_name) ?? str(config._name_or_path),
    chatTemplate: str(manifest.chat_template),
    blockCount: pick(from, ['num_hidden_layers', 'n_layer', 'num_layers']),
    contextLength: pick(from, ['max_position_embeddings', 'context_length', 'max_seq_len']),
    expertCount: pick(from, ['num_experts', 'n_routed_experts', 'num_local_experts', 'moe_num_experts']),
    hiddenSize: pick(from, ['hidden_size', 'n_embd', 'd_model']),
    kvHeads: pick(from, ['num_key_value_heads', 'n_kv_heads']),
    headCount: pick(from, ['num_attention_heads', 'n_head'])
  }
}
