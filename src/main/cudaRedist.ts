// Installs the CUDA Toolkit on Linux without administrator rights, from NVIDIA's redistributable
// archives (https://developer.download.nvidia.com/compute/cuda/redist/). NVIDIA publishes, for each
// release, a manifest (redistrib_<release>.json) that names every component's archive with its
// SHA-256, and the archives are laid out as one toolkit when unpacked over each other. The app picks
// what a build needs (nvcc, the runtime, cuBLAS, the C++ headers, the CRT and NVVM parts of CUDA 13),
// downloads each archive with a check of its hash, and unpacks them into
//
//   <engines folder>/.sdk/cuda/<release>-<platform>/
//
// That is about 1 GB instead of the 4 GB of NVIDIA's runfile, needs no root and no distribution
// package, and leaves the system alone. The machine's own toolkit is used when it has one that fits;
// this runs only when there is none (see buildTools.ts and cardSdk.ts).

import { existsSync, promises as fsPromises, symlinkSync } from 'fs'
import { join } from 'path'
import { execFile } from 'child_process'
import { run, fail } from './runLogged'
import { defaultHttp, type RocmHttp } from './rocmSdk'
import { downloadVerified, type DownloadHooks, type CudaInstallResult } from './cudaInstaller'
import { CUDA_APP_MARKER, appCudaDir, appCudaRoots, compareCudaVersions, cudaVersionOf, missingCudaParts } from './cudaSdk'

export const REDIST_BASE = 'https://developer.download.nvidia.com/compute/cuda/redist/'

export type RedistPlatform = 'linux-x86_64' | 'linux-sbsa'

// NVIDIA names 64-bit ARM servers "sbsa".
export function redistPlatform(arch: string = process.arch, platform: string = process.platform): RedistPlatform | null {
  if (platform !== 'linux') return null
  if (arch === 'x64') return 'linux-x86_64'
  if (arch === 'arm64') return 'linux-sbsa'
  return null
}

// What a build of llama.cpp or Basalt needs, by the component names in the manifests. CUDA 13 split the
// CRT headers and the NVVM compiler off nvcc and renamed the C++ headers (cuda_cccl became cccl), so a
// component may go by two names and the later releases have pieces the earlier ones do not.
export const REDIST_COMPONENTS: { names: string[]; required: boolean; why: string }[] = [
  { names: ['cuda_nvcc'], required: true, why: 'the compiler' },
  { names: ['cuda_cudart'], required: true, why: 'the runtime and its headers' },
  { names: ['libcublas'], required: true, why: 'cuBLAS' },
  { names: ['cccl', 'cuda_cccl'], required: true, why: 'thrust, cub and libcu++' },
  { names: ['cuda_crt'], required: false, why: 'the CRT headers (CUDA 13)' },
  { names: ['libnvvm'], required: false, why: 'the NVVM compiler (CUDA 13)' },
  { names: ['cuda_cuobjdump'], required: false, why: 'cuobjdump' },
  { names: ['cuda_nvtx'], required: false, why: 'the NVTX headers' },
  { names: ['cuda_profiler_api'], required: false, why: 'the profiler API header' }
]

export interface RedistComponent { name: string; version: string; file: string; url: string; sha256: string; size: number }
export interface RedistPlan { release: string; platform: RedistPlatform; components: RedistComponent[]; skipped: string[] }

// The releases the index lists (redistrib_13.5.1.json), oldest first.
export function parseReleaseIndex(html: string): string[] {
  const found = new Set<string>()
  for (const m of html.matchAll(/redistrib_(\d+\.\d+\.\d+)\.json/g)) found.add(m[1])
  return [...found].sort(compareCudaVersions)
}

export interface ReleaseWish {
  // "12.4": only that series.
  series?: string
  // A build that needs CUDA 13 or newer.
  minVersion?: string
  // The newest major the driver runs (a toolkit newer than the driver's CUDA makes programs that do not start).
  maxMajor?: number
}

export function pickRelease(releases: string[], wish: ReleaseWish): string | null {
  const fits = releases.filter(r =>
    (!wish.series || r === wish.series || r.startsWith(`${wish.series}.`)) &&
    (!wish.minVersion || compareCudaVersions(r, wish.minVersion) >= 0) &&
    (wish.maxMajor === undefined || parseInt(r, 10) <= wish.maxMajor))
  return fits.sort(compareCudaVersions).pop() ?? null
}

// The components of a manifest a build needs, with where to fetch each. Throws when a required one is not there
// for this platform.
export function planFromManifest(manifest: Record<string, any>, platform: RedistPlatform, base: string = REDIST_BASE): RedistPlan {
  const release = String(manifest.release_label ?? '')
  const components: RedistComponent[] = []
  const skipped: string[] = []
  for (const want of REDIST_COMPONENTS) {
    const name = want.names.find(n => manifest[n] && typeof manifest[n] === 'object')
    const entry = name ? manifest[name][platform] : undefined
    if (!name || !entry?.relative_path || !/^[0-9a-f]{64}$/i.test(String(entry.sha256 ?? ''))) {
      if (want.required) throw new Error(`NVIDIA's CUDA ${release || ''} manifest has no ${want.names.join(' or ')} (${want.why}) for ${platform}.`)
      skipped.push(want.names[0])
      continue
    }
    const file = String(entry.relative_path).split('/').pop() as string
    components.push({ name, version: String(manifest[name].version ?? ''), file, url: new URL(entry.relative_path, base).toString(), sha256: String(entry.sha256).toLowerCase(), size: Number(entry.size) || 0 })
  }
  return { release, platform, components, skipped }
}

// "CUDA Version: 13.0" in the first lines of nvidia-smi: the newest CUDA the installed driver runs.
export function parseDriverCudaMajor(output: string): number | null {
  const m = /CUDA Version:\s*(\d+)\.\d+/.exec(output)
  return m ? parseInt(m[1], 10) : null
}

export function driverCudaMajor(): Promise<number | null> {
  return new Promise(resolve => {
    execFile('nvidia-smi', [], { timeout: 8000 }, (err, out) => resolve(err ? null : parseDriverCudaMajor(String(out))))
  })
}

export interface RedistOptions extends ReleaseWish {
  platform?: RedistPlatform
  base?: string
  net?: Pick<RocmHttp, 'getText'>
  // Tests set this; otherwise the driver is asked.
  driverMajor?: number | null
}

async function wishFor(opts: RedistOptions): Promise<{ wish: ReleaseWish; driver: number | null }> {
  const driver = opts.driverMajor !== undefined ? opts.driverMajor : await driverCudaMajor()
  // A series is a choice (a build pinned to 12.4); otherwise the newest the driver runs.
  const maxMajor = opts.maxMajor ?? (opts.series || driver === null ? undefined : driver)
  return { wish: { series: opts.series, minVersion: opts.minVersion, maxMajor }, driver }
}

// The release to install and its components, null when no release fits (the error says why when asked).
export async function resolveCudaRedist(opts: RedistOptions): Promise<RedistPlan | null> {
  const platform = opts.platform ?? redistPlatform()
  if (!platform) return null
  const base = opts.base ?? REDIST_BASE
  const net = opts.net ?? defaultHttp
  const index = await net.getText(base)
  if (index.status !== 200) throw new Error(`NVIDIA's download site answered ${index.status} for its list of CUDA releases.`)
  const { wish } = await wishFor(opts)
  const release = pickRelease(parseReleaseIndex(index.body), wish)
  if (!release) return null
  const manifest = await net.getText(new URL(`redistrib_${release}.json`, base).toString())
  if (manifest.status !== 200) throw new Error(`NVIDIA's download site answered ${manifest.status} for the manifest of CUDA ${release}.`)
  let parsed: Record<string, any>
  try { parsed = JSON.parse(manifest.body) } catch { throw new Error(`The manifest of CUDA ${release} is not readable.`) }
  return planFromManifest(parsed, platform, base)
}

function noReleaseMessage(opts: RedistOptions, driver: number | null): string {
  const need = opts.series ? `CUDA ${opts.series}` : opts.minVersion ? `CUDA ${opts.minVersion} or newer` : 'a CUDA release'
  if (driver !== null && opts.minVersion && parseInt(opts.minVersion, 10) > driver) {
    return `${need} is needed, but the installed NVIDIA driver runs CUDA ${driver} at most, and a toolkit newer than the driver builds programs that do not start. Update the NVIDIA driver and try again.`
  }
  return `NVIDIA's download site lists no release for ${need} on this system.`
}

async function commandExists(cmd: string): Promise<boolean> {
  const dirs = (process.env.PATH || '').split(':').filter(Boolean)
  for (const d of dirs) if (existsSync(join(d, cmd))) return true
  return false
}

export interface CudaRedistInstall extends RedistOptions { rootDir: string }

// Installs the toolkit unless a whole app-made one at least that new is there. The unpacked toolkit is built
// in a staging folder and moved into place at the end, so a failed or cancelled install leaves nothing half-made.
export async function installCudaRedist(opts: CudaRedistInstall, hooks: DownloadHooks): Promise<CudaInstallResult> {
  const note = (l: string) => hooks.log(l, true)
  try {
    const platform = opts.platform ?? redistPlatform()
    if (!platform) fail('The CUDA toolkit is installed from NVIDIA\'s Linux archives for x86-64 and 64-bit ARM only.')
    const { driver } = await wishFor(opts)
    note(`Looking for the CUDA release to install (NVIDIA driver: ${driver === null ? 'not found' : `CUDA ${driver}`})...`)
    const plan = await resolveCudaRedist({ ...opts, platform, driverMajor: driver })
    if (!plan) fail(noReleaseMessage(opts, driver))

    // A toolkit of ours that is whole and not older than this release is enough.
    // (A pinned series is satisfied by a toolkit of that series only: 13.5 does not stand in for 12.4.)
    for (const root of appCudaRoots(opts.rootDir)) {
      const have = cudaVersionOf(root)
      const ofSeries = !opts.series || have === opts.series || !!have?.startsWith(`${opts.series}.`)
      if (have && ofSeries && compareCudaVersions(have, plan.release) >= 0 && missingCudaParts(root, 'linux').length === 0) {
        note(`The CUDA toolkit ${have} the app installed is already the newest.`)
        return { ok: true, root, changed: false }
      }
    }

    if (!(await commandExists('tar')) || !(await commandExists('xz'))) {
      fail('Unpacking NVIDIA\'s archives needs the tar and xz programs (the package is called xz or xz-utils). Install it and try again.')
    }
    const total = plan.components.reduce((n, c) => n + c.size, 0)
    const sdkDir = appCudaDir(opts.rootDir)
    const downloads = join(sdkDir, '.download')
    await fsPromises.mkdir(downloads, { recursive: true })
    if (total) {
      // One archive at a time is kept, and the unpacked toolkit is about twice the archives.
      const stats = await fsPromises.statfs(downloads).catch(() => null)
      if (stats && stats.bavail * stats.bsize < total * 2.5) fail(`Not enough free disk space: about ${(total * 2.5 / 1e9).toFixed(1)} GB are needed to download and unpack CUDA ${plan.release}.`)
    }
    note(`Installing CUDA ${plan.release}${total ? `, a ${(total / 1e9).toFixed(1)} GB download` : ''}: ${plan.components.map(c => c.name).join(', ')}.`)
    if (plan.skipped.length) note(`This release has no ${plan.skipped.join(', ')}; that is fine for its layout.`)

    const staging = join(sdkDir, `.staging-${Date.now()}`)
    await fsPromises.mkdir(staging, { recursive: true })
    try {
      let done = 0
      hooks.progress?.(0)
      for (const c of plan.components) {
        if (hooks.signal.aborted) fail('Cancelled')
        const archive = join(downloads, c.file)
        const base = done
        await downloadVerified(c.url, archive, c.sha256, {
          ...hooks,
          progress: pct => hooks.progress?.(total ? Math.floor((base + c.size * pct / 100) / total * 100) : pct)
        }, { what: `${c.name} archive`, checksumFrom: 'NVIDIA\'s manifest' })
        done += c.size
        note(`Unpacking ${c.name} ${c.version}...`)
        // Every archive holds one folder named after it; its contents are the toolkit's own folders (bin, include, lib, nvvm).
        const code = await run('tar', ['-xJf', archive, '-C', staging, '--strip-components=1'], hooks)
        if (code === null) fail('Cancelled')
        if (code !== 0) fail(`Unpacking ${c.file} failed (exit code ${code}).`)
        await fsPromises.rm(archive, { force: true })
      }
      // nvcc and CMake look for the libraries in lib64; NVIDIA's archives have lib.
      if (existsSync(join(staging, 'lib')) && !existsSync(join(staging, 'lib64'))) symlinkSync('lib', join(staging, 'lib64'))
      await fsPromises.writeFile(join(staging, 'version.json'), JSON.stringify({ cuda: { name: 'CUDA SDK', version: plan.release } }, null, 2))
      await fsPromises.writeFile(join(staging, CUDA_APP_MARKER), JSON.stringify({
        release: plan.release, platform: plan.platform, installedAt: Date.now(),
        components: plan.components.map(c => ({ name: c.name, version: c.version }))
      }, null, 2))
      const lacking = missingCudaParts(staging, 'linux')
      if (lacking.length > 0) fail(`The archives were unpacked, but the toolkit lacks ${lacking.join(', ')}. NVIDIA may have changed the layout of CUDA ${plan.release}; the install was not kept.`)
      const dest = join(sdkDir, `${plan.release}-${plan.platform}`)
      await fsPromises.rm(dest, { recursive: true, force: true })
      await fsPromises.rename(staging, dest)
      note(`CUDA ${plan.release} is installed at ${dest}.`)
      return { ok: true, root: dest, changed: true }
    } finally {
      await fsPromises.rm(staging, { recursive: true, force: true })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: hooks.signal.aborted ? 'Cancelled' : message }
  }
}

// Whether NVIDIA has a newer release than the newest the app installed (within the series, when pinned). Nothing is
// to update when the app has installed none: a toolkit of the system is the system's to update.
export async function cudaRedistUpdateAvailable(opts: CudaRedistInstall): Promise<boolean> {
  const mine = appCudaRoots(opts.rootDir).map(r => cudaVersionOf(r))
    .filter((v): v is string => !!v && (!opts.series || v === opts.series || v.startsWith(`${opts.series}.`))).sort(compareCudaVersions).pop()
  if (!mine) return false
  const plan = await resolveCudaRedist(opts).catch(() => null)
  return !!plan && compareCudaVersions(plan.release, mine) > 0
}
