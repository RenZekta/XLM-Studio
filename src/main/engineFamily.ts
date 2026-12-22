// Where the llama.cpp engines live. llama.cpp and its forks (atomic-llama-cpp-turboquant,
// beellama.cpp, a fork added to the Engine Tracker) are one family, and they share one folder:
//
//   <engines folder>/llama.cpp/<engine folder>/<type>/<version>/
//   <engines folder>/llama.cpp/llama.cpp/vulkan/b13468/
//   <engines folder>/llama.cpp/atomic-llama-cpp-turboquant/vulkan/b13047-3.0.0/
//
// Every other engine (Strata, Ares, Basalt, Caldera) has a folder of its own in the engines folder.
// An "engine folder" is the tracker entry's folderName; it is also the key a build is listed under,
// so the key, the template pins and the build ids do not change with the layout.
//
// Before this layout a family engine's folder sat directly in the engines folder
// (<engines folder>/llama.cpp/<type>/..., <engines folder>/atomic-llama-cpp-turboquant/<type>/...).
// Such an install keeps working where it is until the adoption step moves it (see engineAdopt.ts):
// engineDir answers with the place it is in.

import { existsSync, readdirSync } from 'fs'
import { join } from 'path'

export const LLAMA_FAMILY_DIR = 'llama.cpp'

let family = new Set<string>([LLAMA_FAMILY_DIR.toLowerCase()])

// The folders of the tracker's llama.cpp-style engines (release engines: the entry names no other engine).
export function setLlamaFamily(tracked: Array<{ folderName: string; engine?: string; legacyFolders?: string[] }>): void {
  const next = new Set<string>([LLAMA_FAMILY_DIR.toLowerCase()])
  for (const t of tracked) {
    if (t.engine && t.engine !== 'llama.cpp') continue
    next.add(t.folderName.toLowerCase())
    for (const old of t.legacyFolders ?? []) next.add(old.toLowerCase())
  }
  family = next
}

export function isLlamaFamilyFolder(name: string): boolean {
  return family.has(name.toLowerCase())
}

const isFamilyDirName = (name: string): boolean => name.toLowerCase() === LLAMA_FAMILY_DIR.toLowerCase()

// What sits in <engines folder>/llama.cpp besides the engine folders: the type folders and the
// working folders of llama.cpp as an earlier version laid it out.
export function oldLayoutEntries(root: string): string[] {
  try {
    return readdirSync(join(root, LLAMA_FAMILY_DIR), { withFileTypes: true })
      .filter(e => e.isDirectory() && !isLlamaFamilyFolder(e.name))
      .map(e => e.name)
  } catch {
    return []
  }
}

// The directory of an engine folder: inside the llama.cpp folder for a family engine, a folder of
// its own for any other. A family engine not moved yet is where an earlier version put it.
export function engineDir(root: string, key: string): string {
  if (!isLlamaFamilyFolder(key)) return join(root, key)
  const nested = join(root, LLAMA_FAMILY_DIR, key)
  if (existsSync(nested)) return nested
  if (isFamilyDirName(key)) return oldLayoutEntries(root).length > 0 ? join(root, key) : nested
  const old = join(root, key)
  return existsSync(old) ? old : nested
}

export interface ForkDir {
  key: string
  dir: string
  // Folders inside `dir` that are other engines' (the engine folders in the llama.cpp folder): the
  // listing of this one's own builds leaves them out.
  exclude: Set<string>
}

// The engine folders of an engines folder, whichever layout they are in.
export function listForkDirs(root: string): ForkDir[] {
  const out: ForkDir[] = []
  let top: import('fs').Dirent[]
  try { top = readdirSync(root, { withFileTypes: true }) } catch { return out }
  for (const e of top) {
    if (!e.isDirectory()) continue
    if (!isFamilyDirName(e.name)) { out.push({ key: e.name, dir: join(root, e.name), exclude: new Set() }); continue }
    const inner = readdirSync(join(root, e.name), { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.') && isLlamaFamilyFolder(d.name))
    // llama.cpp itself, as an earlier version laid it out: its type folders are in the folder.
    if (oldLayoutEntries(root).length > 0 || inner.length === 0) {
      out.push({ key: e.name, dir: join(root, e.name), exclude: new Set(inner.map(d => d.name.toLowerCase())) })
    }
    for (const d of inner) out.push({ key: d.name, dir: join(root, e.name, d.name), exclude: new Set() })
  }
  return out
}
