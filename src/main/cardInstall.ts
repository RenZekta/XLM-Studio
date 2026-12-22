// Makes a card's engine ready: clones (or updates) the repository named in the
// card's `source` (or the one a tracker entry of the engine follows), then runs
// the card's `install.steps` inside the clone. Steps are
// programs with arguments, run without a shell, with every output line sent to
// the log. Plain Node, so it can be tested without Electron.

import { existsSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import type { EngineCard } from '../shared/engineCard'
import { run, BuildFailed, type RunHooks } from './runLogged'
import { cloneGitEngineFrom, githubCloneUrl, gitVersionLabel, readHeadCommit } from './strataEngine'
import { writeInstallMarker } from './installMarker'

const PLATFORM = { win32: 'windows', darwin: 'macos', linux: 'linux' } as const

export interface InstallResult { ok: boolean; path?: string; error?: string }

// Package managers on Windows are .cmd shims, which only a shell can start.
const NEEDS_SHELL = new Set(['npm', 'npx', 'pnpm', 'yarn'])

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
  const dest = opts.instance?.dest ?? (source ? join(folder, source.repo.split('/')[1]) : join(folder, 'local'))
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
      const code = await run(cmd, rest, hooks, { cwd: dest, shell, heartbeat: { everyMs: 30000 }, env: opts.env })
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
