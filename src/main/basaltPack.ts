// Reads .basalt packs from disk: the header, and the `meta` section that holds the model's
// facts (the source GGUF's keys). The weights are never read.

import { promises as fsp } from 'fs'
import { BASALT_HEADER_BYTES, parseBasaltHeader, type BasaltHeader } from '../shared/basaltPack'

// The meta section holds the tokenizer's token list too, so it can run to some megabytes.
const META_MAX = 256 * 1024 * 1024

export interface BasaltPackRead {
  size: number
  header: BasaltHeader | null
  meta: Record<string, any> | null
  // Why the header or the meta section could not be read; null when both were.
  problem: string | null
}

export async function readBasaltHeader(path: string): Promise<{ size: number; header: BasaltHeader } | { size: number; problem: string }> {
  let fd: fsp.FileHandle | null = null
  let size = 0
  try {
    fd = await fsp.open(path, 'r')
    size = (await fd.stat()).size
    const frame = Buffer.alloc(BASALT_HEADER_BYTES)
    const got = (await fd.read(frame, 0, frame.length, 0)).bytesRead
    return { size, header: parseBasaltHeader(frame.subarray(0, got)) }
  } catch (e) {
    return { size, problem: (e as Error).message }
  } finally {
    await fd?.close().catch(() => {})
  }
}

export async function readBasaltPack(path: string): Promise<BasaltPackRead> {
  const out: BasaltPackRead = { size: 0, header: null, meta: null, problem: null }
  const head = await readBasaltHeader(path)
  out.size = head.size
  if (!('header' in head)) { out.problem = head.problem; return out }
  out.header = head.header
  // A later part of a pack holds sections of its own and no meta: only part 1 describes the model.
  const section = head.header.sections.find(s => s.name === 'meta')
  if (!section) { out.problem = head.header.part > 0 ? 'this is a later part of a pack; the model is its first part' : 'the file has no meta section'; return out }
  if (section.bytes > META_MAX || section.offset + section.bytes > head.size) { out.problem = 'the meta section is cut short (the file may still be downloading)'; return out }
  let fd: fsp.FileHandle | null = null
  try {
    fd = await fsp.open(path, 'r')
    const raw = Buffer.alloc(section.bytes)
    await fd.read(raw, 0, raw.length, section.offset)
    const parsed = JSON.parse(raw.toString('utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.meta = parsed
    else out.problem = 'the meta section is not a JSON object'
  } catch (e) {
    out.problem = (e as Error).message
  } finally {
    await fd?.close().catch(() => {})
  }
  return out
}

// How many files the pack of this first part has (1 for a single file); undefined when the header cannot be read.
export async function basaltPackFileCount(firstPartPath: string): Promise<number | undefined> {
  const head = await readBasaltHeader(firstPartPath)
  return 'header' in head ? head.header.extraParts + 1 : undefined
}
