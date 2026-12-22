import { existsSync, readFileSync, readdirSync, renameSync, promises as fsPromises } from 'fs'
import { join } from 'path'
import { cloneGitEngine, git, readHeadCommit, updateGitEngine, githubCloneUrl } from './strataEngine'
import { BuildFailed, run, runOrFail, type RunHooks } from './runLogged'
import { withPathFront } from './nodeToolchain'

// XLM Studio updating itself within one version number. The version is a
// milestone, so "newer" means a newer commit on the branch the app was built from.
// The update is built here from a clone of the source, as `npm ci && npm run package`,
// and the installer it makes is kept until the user chooses to install it.
//
// One clone, shared by every system that runs on this machine. Every build starts
// with `npm ci`, which wipes node_modules and installs this system's native binaries
// (esbuild, rollup, electron) from scratch, so a clone is never read warm by the
// other system and no per-system copies are needed.

export const DEFAULT_REPO = 'RenZekta/XLM-Studio'
export const DEFAULT_BRANCH = 'main'

export interface BuildInfo {
  // The commit the running app was built from; null for a build made outside a git checkout.
  commit: string | null
  branch: string
  repo: string
  version: string
}

// resources/build-info.json, written by scripts/write-build-info.js before every build.
export function readBuildInfo(file: string, version: string): BuildInfo {
  let raw: Record<string, unknown> = {}
  try { raw = JSON.parse(readFileSync(file, 'utf-8')) } catch { /* a build made without it */ }
  const text = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback)
  const commit = typeof raw.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(raw.commit) ? raw.commit.toLowerCase() : null
  return { commit, branch: text(raw.branch, DEFAULT_BRANCH), repo: text(raw.repo, DEFAULT_REPO), version }
}

// "<sha>\trefs/heads/main" -> sha
export function parseLsRemote(output: string, ref: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const [sha, name] = line.trim().split(/\s+/)
    if (name === ref && /^[0-9a-f]{40}$/i.test(sha)) return sha.toLowerCase()
  }
  return null
}

export async function latestCommit(repo: string, branch: string): Promise<{ commit: string | null; error?: string }> {
  const url = githubCloneUrl(repo)
  if (!url) return { commit: null, error: `Not a GitHub repository: ${repo}` }
  if (!/^[A-Za-z0-9._\/-]+$/.test(branch) || branch.startsWith('-')) return { commit: null, error: `Not a branch name: ${branch}` }
  const r = await git(['ls-remote', url, `refs/heads/${branch}`], undefined, { timeoutMs: 30000, httpsOnly: true })
  if (!r.ok) return { commit: null, error: r.stderr.split('\n')[0] || 'git ls-remote failed' }
  const commit = parseLsRemote(r.stdout, `refs/heads/${branch}`)
  return commit ? { commit } : { commit: null, error: `Branch ${branch} was not found in ${repo}.` }
}

// The clone's folder, shared by every OS and architecture: <app-update>/source
export function sourceDir(base: string): string {
  return join(base, 'source')
}

// The installer electron-builder made for this system among the files of dist/.
export function pickInstaller(platform: string, files: string[]): string | null {
  const pick = (re: RegExp) => files.filter(f => re.test(f)).sort()[0] ?? null
  if (platform === 'win32') return pick(/setup.*\.exe$/i) ?? pick(/\.exe$/i)
  if (platform === 'darwin') return pick(/\.dmg$/i)
  return pick(/\.AppImage$/i)
}

export interface BuiltUpdate { commit: string; installer: string }

// Clones or updates the source, installs its dependencies, builds and packages it.
export interface Toolchain { ok: true; pathFront: string[] }

export async function buildAppFromSource(
  opts: {
    repo: string; branch: string; baseDir: string; platform?: string
    // Makes sure git, Node.js and npm exist (installing what is missing) before anything is built;
    // pathFront are folders to put in front of PATH for the build's commands.
    prepare?: (hooks: RunHooks) => Promise<Toolchain | { ok: false; error: string }>
  },
  hooks: RunHooks
): Promise<{ ok: true; built: BuiltUpdate } | { ok: false; error: string }> {
  const platform = opts.platform ?? process.platform
  const dir = sourceDir(opts.baseDir)
  let pathFront: string[] = []
  const toolEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => (pathFront.length ? { ...extra, PATH: withPathFront(pathFront) } : extra)
  const npm = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    run('npm', args, hooks, { cwd: dir, env: toolEnv(extra), shell: platform === 'win32' })
  try {
    if (opts.prepare) {
      const tools = await opts.prepare(hooks)
      if (!tools.ok) return { ok: false, error: tools.error }
      pathFront = tools.pathFront
    }
    // Builds before the shared folder kept a clone per OS under <os>-<arch>/source;
    // adopt whichever of those is present rather than re-cloning it.
    if (!existsSync(join(dir, '.git'))) {
      try {
        for (const sub of readdirSync(opts.baseDir)) {
          const old = join(opts.baseDir, sub, 'source')
          if (sub !== 'source' && existsSync(join(old, '.git'))) { try { renameSync(old, dir) } catch {} break }
        }
      } catch { /* first run: nothing to adopt */ }
    }
    if (!existsSync(join(dir, '.git'))) {
      hooks.log(`Cloning ${opts.repo} (${opts.branch}) ...`, true)
      await fsPromises.mkdir(join(dir, '..'), { recursive: true })
      const cloned = await cloneGitEngine(opts.repo, dir, opts.branch)
      if (!cloned.ok) return { ok: false, error: `git clone failed: ${cloned.error}` }
    } else {
      hooks.log('Updating the clone ...', true)
      const up = await updateGitEngine(dir)
      if (up.error) return { ok: false, error: `git update failed: ${up.error}` }
      if (up.skipped) return { ok: false, error: `The clone was left as it is (${up.skipped}). Delete ${dir} to start again.` }
    }
    const commit = readHeadCommit(dir)
    if (!commit) return { ok: false, error: 'Could not read the commit of the clone.' }
    hooks.log(`Building ${commit.slice(0, 7)} ...`, true)

    // The lock file is exact, but a lock written on another OS can disagree with this one's
    // optional packages; then a fresh install is what makes a working node_modules.
    let code = await npm(['ci', '--no-audit', '--no-fund'])
    if (code !== 0 && code !== null) {
      hooks.log('npm ci did not finish; installing from scratch ...', true)
      await fsPromises.rm(join(dir, 'node_modules'), { recursive: true, force: true })
      code = await npm(['install', '--no-audit', '--no-fund'])
    }
    if (code === null) throw new BuildFailed('Cancelled')
    if (code !== 0) throw new BuildFailed(`npm install failed (exit code ${code}). See the log for details.`)

    await fsPromises.rm(join(dir, 'dist'), { recursive: true, force: true })
    await runOrFail('npm', ['run', 'package'], hooks, 'npm run package', {
      cwd: dir, shell: platform === 'win32',
      env: toolEnv({ CSC_IDENTITY_AUTO_DISCOVERY: 'false' }),
      heartbeat: { everyMs: 60000 }
    })

    const files = existsSync(join(dir, 'dist')) ? readdirSync(join(dir, 'dist')) : []
    const name = pickInstaller(platform, files)
    if (!name) return { ok: false, error: `The build finished but dist/ has no installer for this system (${files.join(', ') || 'empty'}).` }
    return { ok: true, built: { commit, installer: join(dir, 'dist', name) } }
  } catch (err) {
    return { ok: false, error: err instanceof BuildFailed ? err.message : (err as Error).message }
  }
}

// What starts the built installer without a window, and relaunches the app afterwards.
// It runs after XLM Studio has quit (or as it quits), because the files in use are replaced.
//   Windows  the NSIS installer with /S (silent, no administrator rights: it installs per user)
//            and --force-run, which starts the new version when it is done.
//   Linux    the new AppImage replaces the running one, which is then started again.
//   macOS    a script that waits for this process to exit, copies the app out of the dmg over
//            the current bundle, and opens it.
export type SilentInstall =
  | { kind: 'spawn'; cmd: string; args: string[] }
  | { kind: 'replace-file'; from: string; to: string; then: { cmd: string; args: string[] } }
  | { error: string }

const MAC_SWAP = [
  'while kill -0 "$1" 2>/dev/null; do sleep 0.5; done',
  'mnt=$(mktemp -d) || exit 1',
  'hdiutil attach -nobrowse -quiet -mountpoint "$mnt" "$2" || exit 1',
  'src=$(ls -d "$mnt"/*.app | head -n 1)',
  'if [ -n "$src" ]; then',
  '  rm -rf "$3.old"',
  '  if mv "$3" "$3.old" && cp -R "$src" "$3"; then rm -rf "$3.old"; else rm -rf "$3"; mv "$3.old" "$3"; fi',
  'fi',
  'hdiutil detach -quiet "$mnt"',
  'open "$3"'
].join('\n')

export function silentInstallPlan(
  platform: string, installer: string,
  where: { appImage?: string; execPath: string; pid: number }
): SilentInstall {
  if (platform === 'win32') return { kind: 'spawn', cmd: installer, args: ['/S', '--updated', '--force-run'] }
  if (platform === 'linux') {
    if (!where.appImage) return { error: 'This copy of XLM Studio is not an AppImage, so it cannot replace itself.' }
    return { kind: 'replace-file', from: installer, to: where.appImage, // A moment later, so the old process has quit and a single-instance lock does not turn the new one away.
      then: { cmd: 'sh', args: ['-c', 'sleep 1.5; exec "$0"', where.appImage] } }
  }
  if (platform === 'darwin') {
    // <name>.app/Contents/MacOS/<binary>
    const bundle = where.execPath.replace(/\/Contents\/MacOS\/[^/]*$/, '')
    if (!bundle.endsWith('.app')) return { error: 'The application bundle of this copy was not found.' }
    return { kind: 'spawn', cmd: 'sh', args: ['-c', MAC_SWAP, 'sh', String(where.pid), installer, bundle] }
  }
  return { error: `Updating itself is not supported on ${platform}.` }
}
