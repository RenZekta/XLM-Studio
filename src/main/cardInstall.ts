// Makes a card's engine ready: clones (or updates) the repository named in the
// card's `source` (or the one a tracker entry of the engine follows), then runs
// the card's `install.steps` inside the clone. Steps are
// programs with arguments, run without a shell, with every output line sent to
// the log. Plain Node, so it can be tested without Electron.

import { existsSync, mkdirSync, readdirSync, promises as fspromises } from 'fs'
import { dirname, join, relative } from 'path'
import type { EngineCard } from '../shared/engineCard'
import { run, BuildFailed, type RunHooks } from './runLogged'
import { isStaleCmakeLine } from './sourceBuild'
import { cloneGitEngineFrom, githubCloneUrl, gitVersionLabel, readHeadCommit } from './strataEngine'
import { repoName } from '../shared/repoSlug'
import { writeInstallMarker } from './installMarker'

const PLATFORM = { win32: 'windows', darwin: 'macos', linux: 'linux' } as const

export interface InstallResult { ok: boolean; path?: string; error?: string }

// Package managers on Windows are .cmd shims, which only a shell can start.
const NEEDS_SHELL = new Set(['npm', 'npx', 'pnpm', 'yarn'])

// Build folders under a clone: folders holding a CMakeCache.txt. Their contents
// are regenerable, and their remembered state (detected compilers, the cache
// entries a preset or the command line seeded) is what survives a failed
// attempt and makes the next one fail in a new way.
function findCmakeBuildTrees(dir: string, depth: number, found: string[]): void {
  let entries: import('fs').Dirent[]
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
  if (entries.some(e => e.isFile() && e.name === 'CMakeCache.txt')) { found.push(dir); return }
  if (depth === 0) return
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue
    findCmakeBuildTrees(join(dir, e.name), depth - 1, found)
  }
}

async function removeCmakeBuildTrees(root: string): Promise<string[]> {
  const found: string[] = []
  // Never the clone root itself, even if a CMakeCache.txt sits there: an engine
  // configured in its own tree keeps its checkout inside the same folder.
  let entries: import('fs').Dirent[]
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { return found }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue
    findCmakeBuildTrees(join(root, e.name), 1, found)
  }
  const removed: string[] = []
  for (const dir of found) {
    try { await fspromises.rm(dir, { recursive: true, force: true }); removed.push(dir) } catch { /* in use; left */ }
  }
  return removed
}

export async function installCardEngine(
  card: EngineCard,
  rootDir: string,
  hooks: RunHooks,
  // `folder` and `source` are those of the tracker entry being installed: a
  // branch or fork of the engine lives in a folder and repository of its own.
  opts: { cloneUrl?: string; platform?: string; folder?: string; source?: { repo: string; branch?: string }; pull?: boolean; instance?: { dest: string; copyFrom?: string }; env?: Record<string, string> } = {}
): Promise<InstallResult> {
  const source = opts.source ?? card.source
  if (!source && !card.install) return { ok: false, error: `${card.label} has no source or install steps in its card.` }
  const platform = PLATFORM[(opts.platform ?? process.platform) as keyof typeof PLATFORM] ?? 'linux'
  const folder = join(rootDir, opts.folder ?? card.engine.folder)
  // A per-OS engine is installed in the clone of this OS, which the caller picked.
  const dest = opts.instance?.dest ?? (source ? join(folder, repoName(source.repo)) : join(folder, 'local'))
  try {
    mkdirSync(opts.instance ? dirname(dest) : folder, { recursive: true })
    if (source) {
      const url = opts.cloneUrl ?? githubCloneUrl(source.repo)
      if (!url) return { ok: false, error: `Not a GitHub repository: ${source.repo}` }
      // The first run on an OS makes its clone from the one another OS left, without fetching
      // it again. Nothing that was built there comes over; the install steps build it here.
      if (opts.instance?.copyFrom && !existsSync(join(dest, '.git'))) {
        hooks.log(`Copying the clone of another system from ${opts.instance.copyFrom}`, true)
        const made = await cloneGitEngineFrom(opts.instance.copyFrom, dest, source.repo)
        if (!made.ok) return { ok: false, error: `Could not copy the clone: ${made.error}` }
      }
      if (existsSync(join(dest, '.git'))) {
        // A rebuild compiles the source as it is, without pulling the branch.
        if (opts.pull === false) {
          hooks.log(`Rebuilding ${source.repo} as it is`, true)
        } else {
          hooks.log(`Updating ${source.repo}`, true)
          const code = await run('git', ['-C', dest, 'pull', '--ff-only'], hooks)
          if (code === null) return { ok: false, error: 'Cancelled' }
          if (code !== 0) return { ok: false, error: 'git pull failed. See the log for details.' }
        }
      } else {
        if (existsSync(dest)) return { ok: false, error: `${dest} already exists and is not a git clone of ${source.repo}.` }
        hooks.log(`Cloning ${source.repo}${source.branch ? ` (${source.branch})` : ''}`, true)
        const args = ['clone', '--progress']
        if (source.branch) args.push('--branch', source.branch)
        args.push('--', url, dest)
        const code = await run('git', args, hooks, { env: { GIT_ALLOW_PROTOCOL: opts.cloneUrl ? 'file:https' : 'https' } })
        if (code === null) return { ok: false, error: 'Cancelled' }
        if (code !== 0) return { ok: false, error: 'git clone failed. See the log for details.' }
      }
    } else mkdirSync(dest, { recursive: true })

    for (const [i, step] of (card.install?.steps ?? []).entries()) {
      if (step.platform && !step.platform.includes(platform)) continue
      const [cmd, ...rest] = step.run.map(t => t.replace(/\{engineDir\}/g, dest))
      hooks.log(`Step ${i + 1}: ${step.run.join(' ')}`, true)
      const shell = (opts.platform ?? process.platform) === 'win32' && NEEDS_SHELL.has(cmd.toLowerCase())
      // A step that fails on CMake's remembered state (an SDK at a new path, an
      // interrupted earlier attempt) does not fail on the code: the build folder
      // itself is what is wrong, and every retry would fail in a new way. Such a
      // step gets one rerun after the build folders go; real compile errors are
      // never retried.
      let sawStaleState = false
      const watch = (line: string) => { if (isStaleCmakeLine(line)) sawStaleState = true }
      let code = await run(cmd, rest, hooks, { cwd: dest, shell, heartbeat: { everyMs: 30000 }, env: opts.env, onLine: watch })
      if (code !== null && code !== 0 && sawStaleState) {
        const gone = await removeCmakeBuildTrees(dest)
        if (gone.length > 0) {
          hooks.log(`CMake's remembered state in this build folder is out of date. Removed ${gone.map(p => relative(dest, p) || '.').join(', ')} and running Step ${i + 1} again from scratch.`, true)
          sawStaleState = false
          code = await run(cmd, rest, hooks, { cwd: dest, shell, heartbeat: { everyMs: 30000 }, env: opts.env, onLine: watch })
        }
      }
      if (code === null) return { ok: false, error: 'Cancelled' }
      if (code !== 0) return { ok: false, error: `Step ${i + 1} (${cmd}) failed with exit code ${code}. See the log for details.` }
    }
    if (existsSync(join(dest, '.git'))) await writeInstallMarker(dest, { via: 'clone', repo: source?.repo, version: await gitVersionLabel(dest), commit: readHeadCommit(dest) })
    hooks.log(`${card.label} is ready.`, true)
    return { ok: true, path: dest }
  } catch (err) {
    return { ok: false, error: err instanceof BuildFailed ? err.message : err instanceof Error ? err.message : String(err) }
  }
}
