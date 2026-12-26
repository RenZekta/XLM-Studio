import { promises as fsp } from 'fs'
import { isAbsolute, join, relative, resolve, sep } from 'path'

// Deleting a whole model folder. Only a folder strictly inside a models folder qualifies, and never one that
// holds a registered models folder or the file of a running engine.

function within(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function refusal(roots: string[], folder: string, inUse: string[]): string | null {
  if (!roots.some(r => within(r, folder))) return 'Only a folder inside a models folder can be deleted'
  if (roots.some(r => resolve(r) === resolve(folder) || within(folder, r))) return 'This folder is, or holds, a models folder'
  if (inUse.some(p => within(folder, p))) return 'A running engine uses a model in this folder. Stop it first.'
  return null
}

export async function describeModelFolder(roots: string[], folder: string, inUse: string[]) {
  const error = refusal(roots, folder, inUse)
  if (error) return { success: false as const, error }
  let files = 0
  let folders = 0
  let bytes = 0
  async function walk(dir: string): Promise<void> {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isDirectory()) { folders++; await walk(path); continue }
      files++
      // A link is removed, not what it points at, so it frees nothing.
      if (e.isFile()) bytes += (await fsp.stat(path)).size
    }
  }
  try {
    await walk(folder)
  } catch (err) {
    return { success: false as const, error: String(err) }
  }
  return { success: true as const, files, folders, bytes }
}

export async function deleteModelFolder(roots: string[], folder: string, inUse: string[]) {
  const error = refusal(roots, folder, inUse)
  if (error) return { success: false as const, error }
  try {
    await fsp.rm(folder, { recursive: true })
    return { success: true as const }
  } catch (err) {
    return { success: false as const, error: String(err) }
  }
}
