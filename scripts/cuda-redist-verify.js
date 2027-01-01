// Verifies the CUDA toolkit the app installs on Linux from NVIDIA's redistributable archives: choosing a release
// (series, minimum, what the driver runs), reading the manifest, downloading and checking each archive, unpacking
// them into one toolkit, finding that toolkit afterwards, and what is not left behind when something goes wrong.
// The archives and the manifest are made here (real .tar.xz files with their real hashes) and served from a local
// server, so everything but NVIDIA's own files is the real code.
//
//   node scripts/cuda-redist-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const crypto = require('crypto')
const { execFileSync } = require('child_process')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cuda-redist-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const R = bundle('src/main/cudaRedist.ts', 'redist')
const S = bundle('src/main/cudaSdk.ts', 'sdk')
const CS = bundle('src/main/cardSdk.ts', 'cardsdk')
const C = bundle('src/shared/engineCard.ts', 'card')
const T = bundle('src/shared/buildTools.ts', 'tools')

// ----- the fake NVIDIA site -----
const PLAT = 'linux-x86_64'
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
function touch(file, text = 'x') { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }

// What each component's archive holds, as NVIDIA lays them out (lib, not lib64; CUDA 13 has crt and nvvm of their own).
function componentFiles(name, version, dir) {
  const f = rel => path.join(dir, rel)
  if (name === 'cuda_nvcc') { touch(f('bin/nvcc')); touch(f('bin/ptxas')); touch(f('bin/fatbinary')); if (parseInt(version, 10) < 13) touch(f('nvvm/bin/cicc')); touch(f('include/crt/host_config.h')) }
  if (name === 'cuda_cudart') { touch(f('include/cuda_runtime.h')); touch(f('lib/libcudart_static.a')); touch(f('lib/libcudart.so.13')); fs.symlinkSync('libcudart.so.13', f('lib/libcudart.so')) }
  if (name === 'libcublas') { touch(f('include/cublas_v2.h')); touch(f('lib/libcublas.so.13.0')); fs.symlinkSync('libcublas.so.13.0', f('lib/libcublas.so')) }
  if (name === 'cccl' || name === 'cuda_cccl') touch(f('include/cccl/thrust/version.h'))
  if (name === 'cuda_crt') touch(f('include/crt/host_config.h'))
  if (name === 'libnvvm') touch(f('nvvm/bin/cicc'))
  if (name === 'cuda_cuobjdump') touch(f('bin/cuobjdump'))
}

const archives = path.join(tmp, 'site-archives')
const releases = {}
function addRelease(label, names, opts = {}) {
  const manifest = { release_date: '2026-01-01', release_label: label, release_product: 'cuda' }
  for (const name of names) {
    const version = `${label}.${opts.sub ?? 1}`
    const top = `${name}-${PLAT}-${version}-archive`
    const work = path.join(tmp, 'work', label, name)
    fs.rmSync(work, { recursive: true, force: true })
    componentFiles(name, label, path.join(work, top))
    const rel = `${name}/${PLAT}/${top}.tar.xz`
    const file = path.join(archives, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    execFileSync('tar', ['-cJf', file, '-C', work, top])
    manifest[name] = { name, license: 'CUDA Toolkit', version, [PLAT]: { relative_path: rel, sha256: sha(file), md5: 'x', size: String(fs.statSync(file).size) } }
  }
  releases[label] = manifest
}
const NEW = ['cuda_nvcc', 'cuda_cudart', 'libcublas', 'cccl', 'cuda_crt', 'libnvvm', 'cuda_cuobjdump']
const OLD = ['cuda_nvcc', 'cuda_cudart', 'libcublas', 'cuda_cccl', 'cuda_cuobjdump']
addRelease('12.4.1', OLD)
addRelease('13.0.2', NEW)
addRelease('13.5.1', NEW)

let corrupt = null   // a file name served damaged
const hits = []
const server = http.createServer((req, res) => {
  hits.push(req.url)
  const url = decodeURIComponent(req.url.split('?')[0])
  if (url === '/redist/') {
    res.setHeader('content-type', 'text/html')
    return res.end('<html><body><pre>' + Object.keys(releases).map(l => `<a href="redistrib_${l}.json">redistrib_${l}.json</a>`).join('\n') + '</pre></body></html>')
  }
  const m = /^\/redist\/redistrib_(\d+\.\d+\.\d+)\.json$/.exec(url)
  if (m) return releases[m[1]] ? res.end(JSON.stringify(releases[m[1]])) : (res.statusCode = 404, res.end())
  const file = path.join(archives, url.replace(/^\/redist\//, ''))
  if (fs.existsSync(file) && file.startsWith(archives)) {
    let body = fs.readFileSync(file)
    if (corrupt && url.endsWith(corrupt)) { body = Buffer.from(body); body[body.length - 3] ^= 0xff }
    res.setHeader('content-length', body.length)
    return res.end(body)
  }
  res.statusCode = 404
  res.end()
})

const hooksFor = (log = [], progress = []) => ({ log: l => log.push(l), killTree: async () => {}, signal: new AbortController().signal, progress: p => progress.push(p) })

;(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}/redist/`
  const engines = path.join(tmp, 'engines')

  // ----- choosing -----
  check('the platform names are NVIDIA\'s', R.redistPlatform('x64', 'linux') === 'linux-x86_64' && R.redistPlatform('arm64', 'linux') === 'linux-sbsa' && R.redistPlatform('x64', 'win32') === null && R.redistPlatform('ia32', 'linux') === null)
  check('the release list is read from the index, once each, oldest first', JSON.stringify(R.parseReleaseIndex('<a href="redistrib_13.0.2.json">x</a> redistrib_12.4.1.json redistrib_13.0.2.json redistrib_13.10.0.json redistrib_9.9.9.json')) === '["9.9.9","12.4.1","13.0.2","13.10.0"]')
  const rels = ['12.4.1', '12.9.1', '13.0.2', '13.1.0', '13.10.0']
  check('the newest release is picked, 13.10 above 13.9', R.pickRelease(rels.concat('13.9.0'), {}) === '13.10.0')
  check('a series picks within it', R.pickRelease(rels, { series: '12.4' }) === '12.4.1' && R.pickRelease(rels, { series: '13.0' }) === '13.0.2' && R.pickRelease(rels, { series: '11.8' }) === null)
  check('a minimum leaves out older releases, a driver\'s major leaves out newer ones', R.pickRelease(rels, { minVersion: '13.0' }) === '13.10.0' && R.pickRelease(rels, { maxMajor: 12 }) === '12.9.1' && R.pickRelease(rels, { minVersion: '13.0', maxMajor: 12 }) === null)
  check('the driver\'s CUDA is read from nvidia-smi', R.parseDriverCudaMajor('| NVIDIA-SMI 580.95.05   Driver Version: 580.95.05   CUDA Version: 13.0 |') === 13 && R.parseDriverCudaMajor('NVIDIA-SMI has failed') === null)

  // ----- the manifest -----
  const p13 = R.planFromManifest(releases['13.5.1'], PLAT, base)
  check('a CUDA 13 manifest gives nvcc, the runtime, cuBLAS, cccl, crt and nvvm with their addresses and hashes', p13.release === '13.5.1' && p13.components.map(c => c.name).join() === 'cuda_nvcc,cuda_cudart,libcublas,cccl,cuda_crt,libnvvm,cuda_cuobjdump' && p13.components.every(c => c.url.startsWith(base) && /^[0-9a-f]{64}$/.test(c.sha256) && c.size > 0))
  const p12 = R.planFromManifest(releases['12.4.1'], PLAT, base)
  check('a CUDA 12 manifest has cuda_cccl for cccl, and no crt or nvvm component, which is fine', p12.components.some(c => c.name === 'cuda_cccl') && p12.skipped.includes('cuda_crt') && p12.skipped.includes('libnvvm'))
  const noBlas = { ...releases['13.5.1'] }; delete noBlas.libcublas
  check('a manifest without a required component is refused, naming it', (() => { try { R.planFromManifest(noBlas, PLAT, base); return false } catch (e) { return /libcublas/.test(e.message) } })())
  check('a component with no usable hash is refused', (() => { const bad = JSON.parse(JSON.stringify(releases['13.5.1'])); bad.cuda_nvcc[PLAT].sha256 = 'nope'; try { R.planFromManifest(bad, PLAT, base); return false } catch (e) { return /cuda_nvcc/.test(e.message) } })())

  const hnet = require(path.join(tmp, 'redist.js'))
  check('over HTTP: the newest release, or the newest the driver runs, or a series', (await R.resolveCudaRedist({ base, driverMajor: null })).release === '13.5.1' && (await R.resolveCudaRedist({ base, driverMajor: 12 })).release === '12.4.1' && (await R.resolveCudaRedist({ base, driverMajor: 13, series: '12.4' })).release === '12.4.1')
  check('over HTTP: nothing fits a minimum the driver is below', (await R.resolveCudaRedist({ base, driverMajor: 12, minVersion: '13.0' })) === null)
  check('a series is a choice: the driver does not hold it back', (await R.resolveCudaRedist({ base, driverMajor: 11, series: '13.0' })).release === '13.0.2')

  // ----- installing -----
  S.setAppCudaFolder(engines)
  for (const k of ['CUDA_PATH', 'CUDA_HOME']) delete process.env[k]
  const savedPath = process.env.PATH
  const log = [], progress = []
  const before = hits.length
  let res = await R.installCudaRedist({ rootDir: engines, base, driverMajor: 13 }, hooksFor(log, progress))
  const dest = path.join(engines, '.sdk', 'cuda', '13.5.1-linux-x86_64')
  check('the install succeeds and returns the toolkit folder in the engines folder\'s .sdk', res.ok && res.root === dest && res.changed === true, JSON.stringify(res))
  const has = rel => fs.existsSync(path.join(dest, rel))
  check('the archives are unpacked over each other into one toolkit', ['bin/nvcc', 'bin/ptxas', 'nvvm/bin/cicc', 'include/crt/host_config.h', 'include/cuda_runtime.h', 'include/cublas_v2.h', 'include/cccl/thrust/version.h', 'lib/libcudart_static.a', 'bin/cuobjdump'].every(has))
  check('links in the archives stay links', fs.lstatSync(path.join(dest, 'lib/libcublas.so')).isSymbolicLink() && fs.readlinkSync(path.join(dest, 'lib/libcublas.so')) === 'libcublas.so.13.0')
  check('lib64 is a link to lib, where nvcc and CMake look', fs.lstatSync(path.join(dest, 'lib64')).isSymbolicLink() && fs.existsSync(path.join(dest, 'lib64', 'libcudart_static.a')))
  check('the toolkit says which release it is, the way NVIDIA\'s own does', S.cudaVersionOf(dest) === '13.5.1' && JSON.parse(fs.readFileSync(path.join(dest, '.xlm-cuda.json'), 'utf8')).components.length === 7)
  check('it is judged whole, and listed as the app\'s own', S.missingCudaParts(dest, 'linux').length === 0 && S.appCudaRoots(engines).join() === dest)
  check('it leaves no download or staging folder behind', fs.readdirSync(path.join(engines, '.sdk', 'cuda')).join() === '.download,13.5.1-linux-x86_64'.split(',').sort().join() && fs.readdirSync(path.join(engines, '.sdk', 'cuda', '.download')).length === 0)
  check('the log says what is installed and the progress reaches the end', log.some(l => /Installing CUDA 13\.5\.1/.test(l)) && log.some(l => /is installed at/.test(l)) && progress.length > 0 && Math.max(...progress) >= 99 && progress.every((p, i) => i === 0 || p >= progress[i - 1] - 100), `${Math.max(...progress)}`)

  // ----- found afterwards, by every search for a toolkit -----
  process.env.PATH = '/nonexistent'
  check('findCudaRoot finds it, with a minimum and a series', S.findCudaRoot()?.root === dest && S.findCudaRoot(undefined, '13.0')?.root === dest && S.findCudaRoot('13.5')?.root === dest && S.findCudaRoot(undefined, '14.0') === null && S.findCudaRoot('12.4') === null)
  const env = S.cudaToolchain(dest, 'linux').env
  check('a build with it has nvcc first on the PATH and CUDA_PATH set, and the program finds its libraries', env.CUDA_PATH === dest && env.PATH.split(path.delimiter)[0] === path.join(dest, 'bin') && S.cudaRuntimeEnv(dest, 'linux').LD_LIBRARY_PATH.split(path.delimiter)[0] === path.join(dest, 'lib64'))
  process.env.PATH = savedPath

  // ----- again, and an update -----
  const archiveHits = () => hits.filter(h => /\.tar\.xz$/.test(h)).length
  const a0 = archiveHits()
  res = await R.installCudaRedist({ rootDir: engines, base, driverMajor: 13 }, hooksFor())
  check('a second install finds it is the newest and downloads nothing', res.ok && res.changed === false && res.root === dest && archiveHits() === a0)
  check('no update is offered while it is the newest', (await R.cudaRedistUpdateAvailable({ rootDir: engines, base, driverMajor: 13 })) === false)
  addRelease('13.6.0', NEW, { sub: 0 })
  check('an update is offered when NVIDIA lists a newer release', (await R.cudaRedistUpdateAvailable({ rootDir: engines, base, driverMajor: 13 })) === true)
  check('and not when the driver cannot run it', (await R.cudaRedistUpdateAvailable({ rootDir: engines, base, driverMajor: 12 })) === false)
  check('with nothing installed by the app there is nothing to update (a system toolkit is the system\'s)', (await R.cudaRedistUpdateAvailable({ rootDir: path.join(tmp, 'empty'), base, driverMajor: 13 })) === false)
  delete releases['13.6.0']

  // ----- series, and an older layout -----
  res = await R.installCudaRedist({ rootDir: engines, base, series: '12.4' }, hooksFor())
  const dest12 = path.join(engines, '.sdk', 'cuda', '12.4.1-linux-x86_64')
  check('a series installs beside the other toolkit: CUDA 12 with nvvm inside nvcc and cuda_cccl', res.ok && res.root === dest12 && fs.existsSync(path.join(dest12, 'nvvm/bin/cicc')) && S.missingCudaParts(dest12, 'linux').length === 0 && fs.existsSync(dest))
  check('the series is found by its own search and the newest by the plain one', S.findCudaRoot('12.4')?.root === dest12 && S.findCudaRoot()?.root === dest)

  // ----- what goes wrong -----
  const e2 = path.join(tmp, 'engines2')
  corrupt = 'libcublas-linux-x86_64-13.5.1.1-archive.tar.xz'
  res = await R.installCudaRedist({ rootDir: e2, base, driverMajor: 13 }, hooksFor())
  check('a damaged archive fails the install on its checksum and is deleted', !res.ok && /does not match the checksum in NVIDIA's manifest/.test(res.error) && !fs.existsSync(path.join(e2, '.sdk', 'cuda', '.download', corrupt)), JSON.stringify(res))
  check('nothing half-made is left: no toolkit, no staging', S.appCudaRoots(e2).length === 0 && fs.readdirSync(path.join(e2, '.sdk', 'cuda')).every(n => !n.startsWith('.staging')))
  corrupt = null
  res = await R.installCudaRedist({ rootDir: e2, base, driverMajor: 13 }, hooksFor())
  check('the same install then succeeds', res.ok && S.appCudaRoots(e2).length === 1)

  const e3 = path.join(tmp, 'engines3')
  res = await R.installCudaRedist({ rootDir: e3, base, driverMajor: 12, minVersion: '13.0' }, hooksFor())
  check('a build that needs CUDA 13 with a driver that runs 12 is told to update the driver', !res.ok && /Update the NVIDIA driver/.test(res.error), res.error)
  res = await R.installCudaRedist({ rootDir: e3, base, series: '9.9' }, hooksFor())
  check('a release NVIDIA does not list is said so', !res.ok && /lists no release for CUDA 9\.9/.test(res.error), res.error)
  const ac = new AbortController()
  ac.abort()
  res = await R.installCudaRedist({ rootDir: e3, base, driverMajor: 13 }, { ...hooksFor(), signal: ac.signal })
  check('a cancelled install says Cancelled and leaves nothing', !res.ok && res.error === 'Cancelled' && S.appCudaRoots(e3).length === 0)
  res = await R.installCudaRedist({ rootDir: e3, base: base.replace('/redist/', '/nowhere/'), driverMajor: 13 }, hooksFor())
  check('an unreachable site is an error with the status, not a crash', !res.ok && /answered 404/.test(res.error), res.error)

  // ----- an incomplete toolkit is not taken for whole -----
  const hollow = path.join(engines, '.sdk', 'cuda', '99.0.0-linux-x86_64')
  touch(path.join(hollow, 'bin/nvcc')); touch(path.join(hollow, '.xlm-cuda.json'), '{}'); touch(path.join(hollow, 'version.json'), JSON.stringify({ cuda: { version: '99.0.0' } }))
  const lacking = S.missingCudaParts(hollow, 'linux')
  check('an app-made toolkit that lacks pieces is reported with their names; a system one is not judged', lacking.length >= 5 && lacking.some(l => /cuBLAS library/.test(l)) && S.missingCudaParts('/usr/local/cuda', 'linux').length === 0)
  fs.rmSync(hollow, { recursive: true, force: true })

  // ----- cards: the minimum, and the install when none fits -----
  const cardRaw = n => JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards', n + '.json'), 'utf8'))
  const withEngine = (extra) => { const c = cardRaw('basalt'); c.engine = { ...c.engine, ...extra }; return C.validateEngineCard(c) }
  check('basalt needs CUDA 13 or newer, and the card says so', cardRaw('basalt').engine.sdkMin === '13.0' && C.validateEngineCard(cardRaw('basalt')).card.engine.sdkMin === '13.0' && cardRaw('caldera').engine.sdkMin === undefined)
  check('a bad minimum is refused, one without an SDK too', withEngine({ sdkMin: 'newest' }).errors.some(e => /engine\.sdkMin/.test(e)) && withEngine({ sdk: undefined, sdkMin: '13.0' }).errors.some(e => /needs engine\.sdk/.test(e)))

  process.env.PATH = '/nonexistent'
  S.setAppCudaFolder(path.join(tmp, 'no-sdk'))
  const installs = []
  const fakeInstall = result => async (o) => { installs.push(o); return result }
  let prep = await CS.prepareCardSdk('cuda', '13.0', path.join(tmp, 'no-sdk'), hooksFor(), { platform: 'linux', install: fakeInstall({ ok: false, error: 'no space' }) })
  check('a CUDA card on Linux with no toolkit installs one, asking for the minimum, and a failure stops the install with the reason', installs.length === 1 && installs[0].minVersion === '13.0' && installs[0].rootDir === path.join(tmp, 'no-sdk') && /CUDA toolkit could not be installed: no space/.test(prep.error))
  installs.length = 0
  prep = await CS.prepareCardSdk('cuda', '13.0', engines, hooksFor(), { platform: 'linux', install: fakeInstall({ ok: true, root: dest, changed: true }) })
  check('it is not installed when the app\'s toolkit already fits', prep.sdk.root === dest && !prep.error && installs.length === 0)
  prep = await CS.prepareCardSdk('cuda', '14.0', engines, hooksFor(), { platform: 'linux', install: fakeInstall({ ok: false, error: 'x' }) })
  check('a toolkit older than the minimum does not count, so one is installed', installs.length === 1 && !!prep.error)
  installs.length = 0
  const install = fakeInstall({ ok: true, root: 'x', changed: true })
  const win = await CS.prepareCardSdk('cuda', '13.0', path.join(tmp, 'no-sdk'), hooksFor(), { platform: 'win32', install })
  check('CUDA is not installed by this off Linux (a warning is all there is)', installs.length === 0 && !win.error && win.sdk.root === null)
  // ROCm is downloaded per GPU family, so without a known AMD GPU the install stops. A ROCm
  // installed on the machine running this is used instead.
  const rocm = await CS.prepareCardSdk('rocm', undefined, path.join(tmp, 'no-sdk'), hooksFor(), { platform: 'linux', install, rocmGpuTarget: async () => null })
  check('a ROCm card with no known AMD GPU stops with the reason, and no CUDA is installed', installs.length === 0 && (rocm.sdk.root ? !rocm.error : /No AMD GPU/.test(rocm.error)))
  check('the warning for a missing toolkit points to NVIDIA\'s download', /developer\.nvidia\.com\/cuda-downloads/.test(CS.cardSdkNote(CS.cardSdk('cuda', path.join(tmp, 'no-sdk'), 'linux', '13.0'))))
  process.env.PATH = savedPath

  // ----- the planning and the wiring -----
  check('Linux CUDA is a managed tool, with no package manager command, whatever the manager', ['apt', 'dnf', 'pacman', 'zypper', null].every(pm => { const p = T.planTools(['cuda'], 'install', 'linux', pm); return p.managed.join() === 'cuda' && p.commands.length === 0 && p.manual.length === 0 }))
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')
  const bt = read('src/main/buildTools.ts')
  check('the build tools install it on Linux with installCudaRedist and offer its size and release beforehand', /installCudaRedist\(\{ rootDir: ctx\.rootDir, series: ctx\.cudaSeries \}, hooks\)/.test(bt) && /resolveCudaRedist\(\{ series: ctx\.cudaSeries \}\)/.test(bt) && /cudaRedistUpdateAvailable\(\{ rootDir: ctx\.rootDir \}\)/.test(bt))
  const ipc = read('src/main/ipc.ts')
  check('a card install prepares each SDK and merges its environment, and a launch uses the merged runtime environment', /for \(const kind of cardSdkKinds\(card\.engine\.sdk\)\)/.test(ipc) && /prepareCardSdk\(kind, cardSdkMin\(card\.engine\.sdkMin, kind\)/.test(ipc) && /mergeCardSdks\(sdks\)\.buildEnv/.test(ipc) && /cardRuntimeEnv\(card\)/.test(ipc))
  check('the engines folder is registered where settings load and where the main folder changes', (ipc.match(/setAppCudaFolder\(/g) || []).length >= 2)
  check('no non-ASCII character in the new files', !/[^\x00-\x7f]/.test(read('src/main/cudaRedist.ts') + read('src/main/cardSdk.ts')))

  server.close()
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})().catch(e => { console.log('FAIL  threw: ' + e.stack); process.exit(1) })
