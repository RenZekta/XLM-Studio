import { existsSync, readdirSync, promises as fsPromises } from 'fs'
import { repoName } from '../shared/repoSlug'
import { join } from 'path'
import { extractBackendTypeFromAssetName } from '../shared/backendType'
import { gitEngineInstances, instanceForOs, instanceNameFor } from './strataEngine'
import { BACKEND_TYPE_MARKER_NAME, moveDir } from './engineFolders'
import { NATIVE_PLATFORM } from './buildPlatform'
import { engineDir, isLlamaFamilyFolder, LLAMA_FAMILY_DIR, oldLayoutEntries } from './engineFamily'
import { WORK_DIRNAME } from './workDirs'
import type { BuildPlatform } from '../shared/assetPlatform'
import type { EngineAdoption } from '../shared/types'

// An engine put into the engines folder by hand ("thrown in") sits wherever the
// user dropped it. This finds such a folder, checks that it is an engine,
// classifies it (which engine, which GPU runtime, which version) and moves it
// into the layout the app's own installs use:
//   llama.cpp builds   <root>/<engine folder>/<type>/<version>/
//   git engines        <root>/<engine folder>/<clone>
// When the app already has an install of the same engine, type and version, or a
// clone for this system, the folder is left alone and reported as a conflict.
// Each engines folder is handled on its own: an engine is classified inside the folder
// it was dropped in and never moves to another.

export interface AdoptTracked {
  folderName: string
  engine: string
  kind: 'release' | 'git'
  // "owner/repo": names the clone of a git engine.
  repo: string
}

export interface AdoptDeps {
  // The server executable of a build inside a folder, or null.
  discoverExe: (dir: string) => { dir: string; exeAbs: string; exeName: string } | null
  // The build is for this system.
  isNative: (dir: string) => boolean
  isStrataClone: (dir: string) => boolean
  // The OS a clone was made on, when it says.
  cloneOs: (dir: string) => BuildPlatform | null
  // What `<exe> --version` prints, null when the program does not run.
  probeVersion: (exeAbs: string, cwd: string) => Promise<string | null>
  // Something is running from this folder: it must not move.
  isBusy: (dir: string) => boolean
  // An install or a build is being made: nothing is moved until it is done.
  isInstalling?: () => boolean
}

export type AdoptReport = EngineAdoption

const GPU_LIBS: Array<{ type: string; names: string[] }> = [
  { type: 'cuda', names: ['ggml-cuda.dll', 'libggml-cuda.so'] },
  { type: 'rocm', names: ['ggml-hip.dll', 'libggml-hip.so'] },
  { type: 'vulkan', names: ['ggml-vulkan.dll', 'libggml-vulkan.so'] },
  { type: 'metal', names: ['ggml-metal.dll', 'libggml-metal.dylib', 'libggml-metal.so'] },
  { type: 'sycl', names: ['ggml-sycl.dll', 'libggml-sycl.so'] },
  { type: 'opencl', names: ['ggml-opencl.dll', 'libggml-opencl.so'] }
]

// The runtime a build talks to: the backend library shipped beside the server
// wins over the folder name, which is free-form. A CUDA build keeps the toolkit
// version its name gives ("cuda-12.4"). No GPU library and no hint in the name
// is a CPU build.
export function classifyBuildType(folderName: string, exeDir: string): string {
  let files: string[] = []
  try { files = readdirSync(exeDir).map(n => n.toLowerCase()) } catch { /* the folder is checked by the caller */ }
  const named = extractBackendTypeFromAssetName(folderName)
  const shipped = GPU_LIBS.find(g => g.names.some(n => files.includes(n)))?.type
  if (shipped === 'cuda') return named.startsWith('cuda') ? named : 'cuda'
  if (shipped) return shipped
  const keyword = /^(cuda|rocm|vulkan|metal|sycl|opencl|avx512|avx2|avx|noavx|arm64|cpu)/.test(named)
  return keyword ? named : 'cpu'
}

// The release tag when the name has one ("b8123"), else what the program says.
export function buildVersionOf(folderName: string, probed: string | null): string {
  const tag = /(?:^|[^a-z0-9])b(\d{3,7})(?![0-9])/i.exec(folderName)
  if (tag) return `b${tag[1]}`
  const printed = probed ? /version:\s*(\d{3,7})/i.exec(probed) : null
  if (printed) return `b${printed[1]}`
  return folderName
}

// The tracked engine a folder name points at ("llama-turboquant-win-cuda" ->
// TurboQuant's folder); llama.cpp when it names none.
export function engineFolderFor(folderName: string, tracked: AdoptTracked[]): string {
  const lower = folderName.toLowerCase()
  const hit = tracked
    .filter(t => t.kind === 'release' && t.folderName.toLowerCase() !== 'llama.cpp')
    .sort((a, b) => b.folderName.length - a.folderName.length)
    .find(t => lower.includes(t.folderName.toLowerCase()))
  return hit?.folderName ?? tracked.find(t => t.engine === 'llama.cpp' && t.kind === 'release')?.folderName ?? 'llama.cpp'
}

export async function adoptLooseEngines(
  root: string, tracked: AdoptTracked[], ignore: Iterable<string>, deps: AdoptDeps
): Promise<AdoptReport> {
  const report: AdoptReport = { adopted: [], conflicts: [], unchecked: [] }
  const skip = new Set(Array.from(ignore, n => n.toLowerCase()))
  for (const t of tracked) skip.add(t.folderName.toLowerCase())
  let entries: import('fs').Dirent[]
  try { entries = await fsPromises.readdir(root, { withFileTypes: true }) } catch { return report }

  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || skip.has(e.name.toLowerCase())) continue
    const from = join(root, e.name)
    if (deps.isBusy(from)) continue
    try {
      // A git engine (Strata) cloned by hand.
      if (deps.isStrataClone(from)) {
        const git = tracked.find(t => t.kind === 'git' && t.engine === 'strata')
        if (!git) { report.unchecked.push({ from, reason: 'Looks like a Strata clone, but Strata is not in the Engine Tracker.' }); continue }
        const forkDir = join(root, git.folderName)
        const os = deps.cloneOs(from) ?? NATIVE_PLATFORM
        const existing = instanceForOs(gitEngineInstances(forkDir), os)
        if (existing) { report.conflicts.push({ from, existing: existing.path, label: `${git.folderName} (${os})` }); continue }
        const dest = join(forkDir, instanceNameFor(forkDir, repoName(git.repo) || git.folderName, os))
        await fsPromises.mkdir(forkDir, { recursive: true })
        await moveDir(from, dest)
        report.adopted.push({ from, to: dest, label: `${git.folderName} (${os})` })
        continue
      }
      // A llama.cpp-style build.
      const found = deps.discoverExe(from)
      if (!found) continue
      if (!deps.isNative(from)) { report.unchecked.push({ from, reason: 'A build for another operating system; left where it is.' }); continue }
      const probed = await deps.probeVersion(found.exeAbs, found.dir)
      if (probed === null) { report.unchecked.push({ from, reason: `${found.exeName} did not run, so the build was not checked.` }); continue }
      const key = engineFolderFor(e.name, tracked)
      const type = classifyBuildType(e.name, found.dir)
      const version = buildVersionOf(e.name, probed)
      const typeDir = join(engineDir(root, key), type)
      const dest = join(typeDir, version)
      const label = `${key} [${type}] (${version})`
      if (existsSync(dest)) { report.conflicts.push({ from, existing: dest, label }); continue }
      await fsPromises.mkdir(typeDir, { recursive: true })
      if (!existsSync(join(typeDir, BACKEND_TYPE_MARKER_NAME))) await fsPromises.writeFile(join(typeDir, BACKEND_TYPE_MARKER_NAME), '')
      await moveDir(from, dest)
      report.adopted.push({ from, to: dest, label })
    } catch (err) {
      report.unchecked.push({ from, reason: `Could not move it: ${(err as Error).message}` })
    }
  }
  return report
}

// ---------------------------------------------------------------------------
// Engines in the layout of an earlier version
// ---------------------------------------------------------------------------

// The llama.cpp engines share one folder: <root>/llama.cpp/<engine folder>/<type>/<version>/ (see
// engineFamily.ts). An earlier version had each engine folder directly in the engines folder
// (<root>/atomic-llama-cpp-turboquant/vulkan/...) and llama.cpp's own type folders in
// <root>/llama.cpp/. This moves them into the new place, in the folder they are in.
//
// Nothing is replaced or deleted but the CMake build trees (.build, .work/<os>/build): a tree holds
// absolute paths of the place it was made in and cannot configure from another, and it only
// speeds up a rebuild. When the new place already has what would be moved (the same engine folder,
// or the same type folder) the old one is left where it is and reported.
const isStaging = (name: string): boolean => name.startsWith('.staging-')

function hasStagingInside(dir: string): boolean {
  try {
    return readdirSync(dir, { withFileTypes: true }).some(t => t.isDirectory() && (isStaging(t.name) ||
      (!t.name.startsWith('.') && readdirSync(join(dir, t.name)).some(isStaging))))
  } catch { return false }
}

async function dropBuildTrees(engineFolder: string): Promise<void> {
  await fsPromises.rm(join(engineFolder, '.build'), { recursive: true, force: true })
  const work = join(engineFolder, WORK_DIRNAME)
  let oses: import('fs').Dirent[] = []
  try { oses = readdirSync(work, { withFileTypes: true }) } catch { return }
  for (const o of oses) if (o.isDirectory()) await fsPromises.rm(join(work, o.name, 'build'), { recursive: true, force: true })
}

export async function adoptOldLayout(root: string, tracked: AdoptTracked[], deps: AdoptDeps): Promise<AdoptReport> {
  const report: AdoptReport = { adopted: [], conflicts: [], unchecked: [] }
  if (deps.isInstalling?.()) return report
  const family = join(root, LLAMA_FAMILY_DIR)
  let top: import('fs').Dirent[]
  try { top = await fsPromises.readdir(root, { withFileTypes: true }) } catch { return report }

  // A llama.cpp engine folder in the engines folder itself (the fork folders of an earlier version).
  for (const e of top) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name.toLowerCase() === LLAMA_FAMILY_DIR.toLowerCase()) continue
    if (!isLlamaFamilyFolder(e.name)) continue
    // Only a folder of the tracker's release engines is moved, never a git engine of that name.
    const entry = tracked.find(t => t.folderName.toLowerCase() === e.name.toLowerCase())
    if (entry && entry.kind === 'git') continue
    const from = join(root, e.name)
    const to = join(family, e.name)
    const label = `${e.name} (into ${LLAMA_FAMILY_DIR}/${e.name})`
    try {
      if (deps.isBusy(from)) continue
      if (hasStagingInside(from)) continue
      if (existsSync(to)) { report.conflicts.push({ from, existing: to, label }); continue }
      await fsPromises.mkdir(family, { recursive: true })
      await dropBuildTrees(from)
      await moveDir(from, to)
      report.adopted.push({ from, to, label })
    } catch (err) {
      report.unchecked.push({ from, reason: `Could not move it into ${LLAMA_FAMILY_DIR}/: ${(err as Error).message}` })
    }
  }

  // llama.cpp's own type and working folders, in the llama.cpp folder itself.
  const loose = oldLayoutEntries(root)
  if (loose.length > 0) {
    const to = join(family, LLAMA_FAMILY_DIR)
    try {
      if (!deps.isBusy(family) && !hasStagingInside(family)) {
        await fsPromises.mkdir(to, { recursive: true })
        await dropBuildTrees(family)
        for (const name of loose) {
          const from = join(family, name)
          const dest = join(to, name)
          const label = `${LLAMA_FAMILY_DIR}/${name} (into ${LLAMA_FAMILY_DIR}/${LLAMA_FAMILY_DIR}/${name})`
          if (existsSync(dest)) { report.conflicts.push({ from, existing: dest, label }); continue }
          if (deps.isBusy(from)) continue
          try {
            await moveDir(from, dest)
            report.adopted.push({ from, to: dest, label })
          } catch (err) {
            report.unchecked.push({ from, reason: `Could not move it into ${LLAMA_FAMILY_DIR}/${LLAMA_FAMILY_DIR}/: ${(err as Error).message}` })
          }
        }
      }
    } catch (err) {
      report.unchecked.push({ from: family, reason: `Could not move it: ${(err as Error).message}` })
    }
  }
  return report
}
