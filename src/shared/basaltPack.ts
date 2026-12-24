// .basalt packs: the model container of Basalt and its forks (Caldera).
// The header and the `meta` section are read the way Basalt's own model_format.hpp and
// tools/model_file.py read them; basalt-verify.js compares the constants marked "mirrors"
// with a cloned Basalt.

import type { ModelEntry } from './types'

export const BASALT_EXT = '.basalt'

export function isBasaltFile(path: string): boolean {
  return path.toLowerCase().endsWith(BASALT_EXT)
}

// A pack too large for one file comes in parts, NAME-01.basalt, NAME-02.basalt, ...
// and the engine takes part 1 only (it finds the others beside it).
const PART_RE = /^(.*)-(\d{2})(\.basalt)$/i

export interface BasaltPartName {
  prefix: string
  index: number
  ext: string
}

export function parseBasaltPartName(fileName: string): BasaltPartName | null {
  const m = PART_RE.exec(fileName)
  return m ? { prefix: m[1], index: parseInt(m[2], 10), ext: m[3] } : null
}

export function basaltPartName(set: Pick<BasaltPartName, 'prefix' | 'ext'>, index: number): string {
  return `${set.prefix}-${String(index).padStart(2, '0')}${set.ext}`
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

// mirrors include/basalt/core/model_format.hpp
const MAGIC = 'BASALTMF'
export const BASALT_HEADER_BYTES = 64 * 1024
const FILE_HEADER_BYTES = 64
const SECTION_ENTRY_BYTES = 128
const SECTION_NAME_BYTES = 64
const VERSIONS = [2, 3]

export interface BasaltSection {
  name: string
  offset: number
  bytes: number
  part: number
}

export interface BasaltHeader {
  version: number
  fileBytes: number
  // This file's index in the pack (0 for part 1) and how many files follow it.
  part: number
  extraParts: number
  sections: BasaltSection[]
}

export function parseBasaltHeader(frame: Uint8Array): BasaltHeader {
  if (frame.length < FILE_HEADER_BYTES) throw new Error('the file is shorter than a .basalt header')
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const magic = String.fromCharCode(...frame.subarray(0, 8))
  if (magic !== MAGIC) throw new Error('the file does not begin with a BASALTMF header')
  const version = view.getUint32(8, true)
  if (!VERSIONS.includes(version)) throw new Error(`the file is format version ${version}; this reader knows ${VERSIONS.join(' and ')}`)
  const count = view.getUint32(12, true)
  const max = Math.floor((BASALT_HEADER_BYTES - FILE_HEADER_BYTES) / SECTION_ENTRY_BYTES)
  if (count > max) throw new Error(`the header lists ${count} sections, more than a header holds`)
  if (frame.length < FILE_HEADER_BYTES + count * SECTION_ENTRY_BYTES) throw new Error('the section table is cut short')
  const sections: BasaltSection[] = []
  for (let i = 0; i < count; i++) {
    const o = FILE_HEADER_BYTES + i * SECTION_ENTRY_BYTES
    const raw = frame.subarray(o, o + SECTION_NAME_BYTES)
    const end = raw.indexOf(0)
    const name = new TextDecoder().decode(end < 0 ? raw : raw.subarray(0, end))
    sections.push({
      name,
      offset: Number(view.getBigUint64(o + SECTION_NAME_BYTES, true)),
      bytes: Number(view.getBigUint64(o + SECTION_NAME_BYTES + 8, true)),
      part: frame[o + SECTION_NAME_BYTES + 8 + 8 + 32]
    })
  }
  return { version, fileBytes: Number(view.getBigUint64(16, true)), part: frame[24], extraParts: frame[25], sections }
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

// What the editors read about a model: the facts the GGUF reader gives for a GGUF file, read
// from the pack's `meta` section, whose `gguf_kv` carries the source file's keys.
export interface BasaltFacts {
  architecture: string | null
  modelName: string | null
  chatTemplate: string | null
  blockCount: number | null
  contextLength: number | null
  expertCount: number | null
  expertUsedCount: number | null
  hiddenSize: number | null
  headCount: number | null
  kvHeads: number | null
  vocabSize: number | null
  hasNativeMtp: boolean
  hasVision: boolean
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function basaltFacts(meta: Record<string, any>, sectionNames: string[] = []): BasaltFacts {
  const kv: Record<string, any> = meta && typeof meta.gguf_kv === 'object' && meta.gguf_kv ? meta.gguf_kv : {}
  const arch = typeof kv['general.architecture'] === 'string' ? kv['general.architecture'].toLowerCase() : null
  const of = (suffix: string): number | null => {
    if (arch && num(kv[`${arch}.${suffix}`]) !== null) return num(kv[`${arch}.${suffix}`])
    const key = Object.keys(kv).find(k => k.endsWith(`.${suffix}`))
    return key ? num(kv[key]) : null
  }
  const name = typeof kv['general.name'] === 'string' && kv['general.name'] ? kv['general.name'] : typeof meta.name === 'string' && meta.name ? meta.name : null
  const tokens = kv['tokenizer.ggml.tokens']
  return {
    architecture: arch,
    modelName: name,
    chatTemplate: typeof kv['tokenizer.chat_template'] === 'string' ? kv['tokenizer.chat_template'] : null,
    blockCount: of('block_count'),
    contextLength: of('context_length'),
    expertCount: of('expert_count'),
    expertUsedCount: of('expert_used_count'),
    hiddenSize: of('embedding_length'),
    headCount: of('attention.head_count'),
    kvHeads: of('attention.head_count_kv'),
    vocabSize: Array.isArray(tokens) ? tokens.length : null,
    // A pack carries its drafter as the mtp/* sections.
    hasNativeMtp: sectionNames.some(n => n.startsWith('mtp/')),
    hasVision: sectionNames.includes('vision/mmproj')
  }
}

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

// Folds the parts of each pack into one entry named after the set (NAME.basalt). Its path is
// part 1, the only file the engine takes, and its size that of the parts present. A part
// other than the first is not listed (when part 1 is there). `totalOf` gives how many files a part 1 says the pack
// has (its header); a pack whose part 1 cannot be read counts the parts it finds.
export function groupBasaltParts(files: ModelEntry[], totalOf: (first: ModelEntry) => number | undefined = () => undefined): ModelEntry[] {
  const sets = new Map<string, Array<{ file: ModelEntry; part: BasaltPartName }>>()
  const order: Array<ModelEntry | string> = []
  for (const file of files) {
    const part = parseBasaltPartName(file.name)
    if (!part || part.index < 1) { order.push(file); continue }
    const key = `${part.prefix.toLowerCase()}|${part.ext.toLowerCase()}`
    if (!sets.has(key)) { sets.set(key, []); order.push(key) }
    sets.get(key)!.push({ file, part })
  }
  const out: ModelEntry[] = []
  for (const item of order) {
    if (typeof item !== 'string') { out.push(item); continue }
    const members = sets.get(item)!.sort((a, b) => a.part.index - b.part.index)
    const first = members.find(m => m.part.index === 1)
    // A file numbered like a later part with no part 1 beside it is an ordinary pack.
    if (!first) { out.push(...members.map(m => m.file)); continue }
    // A lone NAME-01.basalt is a pack of one part only when its header says so.
    const total = Math.max(totalOf(first.file) ?? members.length, members.length)
    if (total < 2) { out.push(first.file); continue }
    const present = new Set(members.map(m => m.part.index)).size
    out.push({
      name: `${first.part.prefix}${first.part.ext}`,
      path: first.file.path,
      size: members.reduce((sum, m) => sum + m.file.size, 0),
      shards: { present, total, files: members.map(m => m.file) }
    })
  }
  return out
}
