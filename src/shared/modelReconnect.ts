import type { ModelGroup } from './types'

// A Template whose model file is gone is pointed at a detected model of the same file name, so
// moving a models folder or changing which folders are listed does not leave it broken.

function fileName(p: string): string {
  return (p.split(/[/\\]/).pop() ?? '').toLowerCase()
}

interface Hit { path: string; group: ModelGroup }

function sameNamed(missingPath: string, files: Iterable<Hit>): Hit[] {
  const name = fileName(missingPath)
  const hits: Hit[] = []
  for (const f of files) if (fileName(f.path) === name && !hits.some(h => h.path === f.path)) hits.push(f)
  return hits
}

// Every detected model file named like the missing one, in the order the groups are listed. A
// shard of a set is matched by its own name.
export function findSameNamedModels(missingPath: string, groups: readonly ModelGroup[]): { path: string; group: ModelGroup }[] {
  const files: Hit[] = []
  for (const group of groups) for (const m of group.models) for (const f of m.shards?.files ?? [m]) files.push({ path: f.path, group })
  return sameNamed(missingPath, files)
}

// The one detected model with that name. Two or more is a conflict, and is left for the person
// to settle, as none of them is more likely than the others.
export function findSameNamedModel(missingPath: string, groups: readonly ModelGroup[]): { path: string; group: ModelGroup } | null {
  const hits = findSameNamedModels(missingPath, groups)
  return hits.length === 1 ? hits[0] : null
}

// The projector of the new model's folder that has the missing projector's file name.
export function findSameNamedMmproj(missingPath: string, group: ModelGroup): string | null {
  const hits = sameNamed(missingPath, group.mmprojs.map(m => ({ path: m.path, group })))
  return hits.length === 1 ? hits[0].path : null
}
