import { readFile, stat } from 'fs/promises'
import { isRadFile, readRadFacts, readRadWeights } from './radPack'
import { ggufPresentShards, ggufShardPaths, readGgufTensors } from './ggufTensors'
import { summarizeRadiance, type RadianceModel, type RadWeight } from '../shared/radianceMemory'

// amdgpu pins through TTM, whose page limit is often half of RAM.
export async function pinLimitMB(): Promise<number | null> {
  if (process.platform !== 'linux') return null
  try {
    const pages = Number(await readFile('/sys/module/ttm/parameters/pages_limit', 'utf-8'))
    return pages > 0 ? Math.floor(pages * 4096 / (1024 * 1024)) : null
  } catch { return null }
}

const cache = new Map<string, { stamp: string; model: RadianceModel }>()

// Reads only the headers, of every shard for a split GGUF.
export async function readRadianceModel(path: string): Promise<RadianceModel> {
  const info = await stat(path)
  const stamp = `${info.size}:${info.mtimeMs}`
  const known = cache.get(path)
  if (known?.stamp === stamp) return known.model

  let weights: RadWeight[] = []
  let meta: Record<string, string | number> = {}
  let arch = ''
  if (isRadFile(path)) {
    weights = await readRadWeights(path)
    const facts = await readRadFacts(path)
    meta = facts.values
    arch = facts.architecture ?? ''
  } else {
    if (ggufShardPaths(path) === null) throw new Error('some parts of this split model are missing')
    for (const shard of ggufPresentShards(path)) {
      const table = await readGgufTensors(shard)
      meta = { ...table.values, ...meta }
      arch ||= table.arch ?? ''
      weights = weights.concat(table.tensors.map(t => ({ name: t.name, bytes: t.bytes, layer: -1, expert: -1 })))
    }
  }
  const model = summarizeRadiance(weights, meta, arch)
  cache.set(path, { stamp, model })
  return model
}
