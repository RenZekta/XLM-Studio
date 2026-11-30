// Reads .strata packs from disk and asks an installed engine what it makes of one.

import { execFile } from 'child_process'
import { existsSync, promises as fsp } from 'fs'
import { join } from 'path'
import * as zlib from 'zlib'
import {
  STRATA_MANIFEST_MAX, StrataNeedsZstd, decodeStoredZstdFrame, parseStrataImportPlan, parseStrataPackHeader,
  type StrataImportPlan, type StrataPackHeader
} from '../shared/strataPack'
import { venvPython } from './strataDrafting'

export interface StrataPackRead {
  size: number
  header: StrataPackHeader | null
  manifest: Record<string, any> | null
  // Why the header or the manifest could not be read; null when both were.
  problem: string | null
  // True when the header is not a STRATA header at all, so the file is not a pack.
  notAPack: boolean
}

function unzstd(raw: Uint8Array): Uint8Array {
  try {
    return decodeStoredZstdFrame(raw)
  } catch (e) {
    if (!(e instanceof StrataNeedsZstd)) throw e
  }
  const fn = (zlib as any).zstdDecompressSync as undefined | ((b: Uint8Array) => Buffer)
  if (typeof fn !== 'function') throw new Error('Section 0 is compressed and this Node has no zstd')
  return fn(raw)
}

export async function readStrataPack(path: string): Promise<StrataPackRead> {
  const out: StrataPackRead = { size: 0, header: null, manifest: null, problem: null, notAPack: false }
  let fd: fsp.FileHandle | null = null
  try {
    fd = await fsp.open(path, 'r')
    out.size = (await fd.stat()).size
    const frame = Buffer.alloc(4096)
    const got = (await fd.read(frame, 0, frame.length, 0)).bytesRead
    try {
      out.header = parseStrataPackHeader(frame.subarray(0, got), out.size)
    } catch (e) {
      out.problem = (e as Error).message
      out.notAPack = /does not begin with a STRATA/.test(out.problem)
      return out
    }
    const { offset, length } = out.header.section0
    if (length > STRATA_MANIFEST_MAX) { out.problem = 'Section 0 is larger than Strata reads'; return out }
    const raw = Buffer.alloc(length)
    await fd.read(raw, 0, length, offset)
    try {
      const json = Buffer.from(unzstd(raw)).toString('utf8')
      const parsed = JSON.parse(json)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out.manifest = parsed
      else out.problem = 'Section 0 is not a manifest'
    } catch (e) {
      out.problem = (e as Error).message
    }
  } catch (e) {
    out.problem = (e as Error).message
  } finally {
    await fd?.close().catch(() => {})
  }
  return out
}

// The engine's own reading of a file: `strata.py models import FILE --plan --json`.
// Null when the engine cannot answer (no environment yet, an engine without the
// command, a timeout), and the caller then keeps what it knows without it.
export function strataImportPlan(sourceDir: string, file: string, timeoutMs = 120_000): Promise<StrataImportPlan | null> {
  const py = venvPython(sourceDir)
  const script = join(sourceDir, 'strata.py')
  if (!existsSync(py) || !existsSync(script)) return Promise.resolve(null)
  return new Promise(resolve => {
    execFile(py, [script, 'models', 'import', file, '--plan', '--json'], {
      cwd: sourceDir, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    }, (_err, stdout) => resolve(parseStrataImportPlan(String(stdout || ''))))
  })
}
