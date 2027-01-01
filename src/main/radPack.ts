import { promises as fsp } from 'fs'

// .rad, the model container of Radiance (abi/rad_format.h): a header, a string blob and a table of metadata.

const MAGIC = 0x31444152 // "RAD1"
const HEADER_BYTES = 88
const KV_BYTES = 24
const INT = 1
const STR = 2
const F64 = 100

export function isRadFile(path: string): boolean {
  return path.toLowerCase().endsWith('.rad')
}

export interface RadFacts {
  architecture: string | null
  modelName: string | null
  quant: string | null
  values: Record<string, string | number>
}

export async function readRadFacts(path: string): Promise<RadFacts> {
  const file = await fsp.open(path, 'r')
  try {
    const { size } = await file.stat()
    const read = async (offset: number, length: number) => {
      if (offset < 0 || length < 0 || offset + length > size) throw new Error('the file is cut short or damaged')
      const buf = Buffer.alloc(length)
      await file.read(buf, 0, length, offset)
      return buf
    }
    const head = await read(0, HEADER_BYTES)
    if (head.readUInt32LE(0) !== MAGIC) throw new Error('not a .rad container')
    const u64 = (buf: Buffer, at: number) => Number(buf.readBigUInt64LE(at))
    const strOff = u64(head, 56)
    const strBytes = u64(head, 64)
    const metaOff = u64(head, 72)
    const metaCount = u64(head, 80)
    if (metaCount > 4096) throw new Error('the metadata table is implausibly large')
    const str = async (offset: number) => {
      if (offset <= 0 || offset >= strBytes) return ''
      const buf = await read(strOff + offset, Math.min(4096, strBytes - offset))
      const end = buf.indexOf(0)
      return buf.toString('utf8', 0, end < 0 ? buf.length : end)
    }
    const table = await read(metaOff, metaCount * KV_BYTES)
    const values: Record<string, string | number> = {}
    for (let i = 0; i < metaCount; i++) {
      const at = i * KV_BYTES
      const type = table.readUInt32LE(at + 8)
      const key = await str(u64(table, at))
      if (type === INT) values[key] = Number(table.readBigInt64LE(at + 16))
      else if (type === F64) values[key] = table.readDoubleLE(at + 16)
      else if (type === STR) values[key] = await str(u64(table, at + 16))
    }
    return {
      architecture: (await str(u64(head, 16))) || null,
      modelName: (await str(u64(head, 24))) || null,
      quant: (await str(u64(head, 32))) || null,
      values
    }
  } finally {
    await file.close()
  }
}

const ENTRY_BYTES = 136

// The weight directory: each tensor's name, size, layer and routed expert.
export async function readRadWeights(path: string): Promise<Array<{ name: string; bytes: number; layer: number; expert: number }>> {
  const file = await fsp.open(path, 'r')
  try {
    const { size } = await file.stat()
    const read = async (offset: number, length: number) => {
      if (offset < 0 || length < 0 || offset + length > size) throw new Error('the file is cut short or damaged')
      const buf = Buffer.alloc(length)
      await file.read(buf, 0, length, offset)
      return buf
    }
    const head = await read(0, 104)
    if (head.readUInt32LE(0) !== MAGIC) throw new Error('not a .rad container')
    const u64 = (buf: Buffer, at: number) => Number(buf.readBigUInt64LE(at))
    const strBytes = u64(head, 64)
    const count = u64(head, 96)
    if (count > 1_000_000 || strBytes > 256 * 1024 * 1024) throw new Error('the weight table is implausibly large')
    const strings = await read(u64(head, 56), strBytes)
    const table = await read(u64(head, 88), count * ENTRY_BYTES)
    return Array.from({ length: count }, (_, i) => {
      const at = i * ENTRY_BYTES
      const from = u64(table, at)
      const end = strings.indexOf(0, from)
      return {
        name: strings.toString('utf8', from, end < 0 ? strings.length : end),
        layer: table.readInt32LE(at + 80),
        expert: table.readInt32LE(at + 84),
        bytes: u64(table, at + 112)
      }
    })
  } finally {
    await file.close()
  }
}
