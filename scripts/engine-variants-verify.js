// Verifies how several installs of one engine are told apart: the install marker,
// identical copies listed once, `-custom` / `-custom-N` for differing ones, the
// `old-` prefix, and when an outdated install may be deleted.
//
//   node scripts/engine-variants-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-variants-'))
function load(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const V = load('src/shared/engineVariants.ts', 'variants')
const C = load('src/shared/engineCleanup.ts', 'cleanup')
const M = load('src/main/installMarker.ts', 'marker')
const I = load('src/shared/engineInstall.ts', 'install')
const B = load('src/shared/benchmarkPrompt.ts', 'bench')

const build = (id, over = {}) => ({
  id, name: '1000', version: '1000', displayName: `llama.cpp [cuda] (${over.version ?? '1000'})`, engine: 'llama.cpp',
  backendKey: 'llama.cpp', backendType: 'cuda', path: `/e/${id}`, exe: 'llama-server', rootDir: '/e', external: false,
  tracked: true, ...over
})
const facts = (entries) => new Map(Object.entries(entries))
const none = () => null

// ----- One install: untouched -----
let r = V.resolveVariants([build('a')], facts({}), none)
check('a single install keeps its name', r.builds.length === 1 && r.builds[0].versionLabel === '1000' && r.builds[0].name === '1000')

// ----- Identical copies -----
r = V.resolveVariants([build('a'), build('b', { tracked: false })], facts({ a: { dirty: false, fingerprint: 'x' }, b: { dirty: false, fingerprint: 'x' } }), none)
check('identical copies are listed once', r.builds.length === 1 && r.duplicates.length === 1)
check('the app\'s own copy is the one listed', r.builds[0].id === 'a' && r.duplicates[0].hidden[0] === '/e/b')

// ----- One modified clone beside a clean one -----
r = V.resolveVariants([build('a'), build('b', { tracked: false })], facts({ a: { dirty: false, fingerprint: 'x' }, b: { dirty: true, fingerprint: 'y' } }), none)
check('a modified copy becomes -custom', r.builds.length === 2 && r.builds.find(b => b.id === 'b').versionLabel === '1000-custom')
check('the clean copy keeps the plain version', r.builds.find(b => b.id === 'a').versionLabel === '1000')
check('a custom copy is pinned by a name of its own', r.builds.find(b => b.id === 'b').name === '1000-custom' && r.builds.find(b => b.id === 'a').name === '1000')
check('the display name carries the label', r.builds.find(b => b.id === 'b').displayName.endsWith('(1000-custom)'))

// ----- Several custom copies -----
r = V.resolveVariants([build('a'), build('b', { tracked: false }), build('c', { tracked: false })], facts({ a: { dirty: false, fingerprint: 'x' }, b: { dirty: true, fingerprint: 'y' }, c: { dirty: true, fingerprint: 'z' } }), none)
check('several differing custom copies are numbered', r.builds.map(b => b.versionLabel).sort().join() === '1000,1000-custom-1,1000-custom-2', r.builds.map(b => b.versionLabel).join())
r = V.resolveVariants([build('b', { tracked: false }), build('c', { tracked: false })], facts({ b: { dirty: true, fingerprint: 'y' }, c: { dirty: true, fingerprint: 'y' } }), none)
check('identical custom copies are listed once, not numbered', r.builds.length === 1 && r.builds[0].versionLabel === '1000' && r.duplicates.length === 1)
r = V.resolveVariants([build('b'), build('c')], facts({ b: { dirty: true, fingerprint: 'y' }, c: { dirty: true, fingerprint: 'z' } }), none)
check('with no clean copy every differing one is custom', r.builds.map(b => b.versionLabel).sort().join() === '1000-custom-1,1000-custom-2', r.builds.map(b => b.versionLabel).join())

// ----- Different versions are not copies of each other -----
r = V.resolveVariants([build('a'), build('b', { name: '1100', version: '1100' })], facts({}), none)
check('different versions are not grouped', r.builds.length === 2 && r.duplicates.length === 0)

// ----- old- -----
const latestOf = () => ({ tag: '1100', commit: null })
r = V.resolveVariants([build('a'), build('b', { name: '1100', version: '1100' })], facts({}), latestOf)
check('an older install is prefixed old-', r.builds.find(b => b.id === 'a').versionLabel === 'old-1000' && r.builds.find(b => b.id === 'a').old === true)
check('the latest install is not', r.builds.find(b => b.id === 'b').versionLabel === '1100' && !r.builds.find(b => b.id === 'b').old)
check('the folder name is untouched by old-', r.builds.find(b => b.id === 'a').name === '1000')
r = V.resolveVariants([build('a'), build('b', { tracked: false })], facts({ a: { dirty: false, fingerprint: 'x' }, b: { dirty: true, fingerprint: 'y' } }), latestOf)
check('old- comes before the version and -custom after it', r.builds.map(b => b.versionLabel).sort().join() === 'old-1000,old-1000-custom')
check('nothing is old when the tracker has not said', V.resolveVariants([build('a')], facts({}), none).builds[0].old === false)
check('a commit matches by prefix', V.isLatestInstall({ version: 'v1', commit: 'abc1234' }, { tag: null, commit: 'abc1234def5678' }) === true && V.isLatestInstall({ version: 'v1', commit: 'abc1234' }, { tag: null, commit: 'ffff000' }) === false)
check('a newer install than the tracker\'s is not old', V.isLatestInstall({ version: '1200', commit: null }, { tag: 'b1100' }) === true)
check('versions of a repo, one entry per label', V.versionsOfRepo([{ ...build('a'), versionLabel: 'old-1' }, { ...build('b'), versionLabel: 'old-1' }, { ...build('c'), versionLabel: '2' }]).join() === 'old-1,2')

// ----- Deleting old installs -----
const on = { removeFilesWithTracker: true, keepPinnedVersions: true, keepForManualCleanup: false }
const off = C.DEFAULT_ENGINE_CLEANUP
check('defaults: remove files with the tracker, keep nothing', off.removeFilesWithTracker === true && off.keepPinnedVersions === false && off.keepForManualCleanup === false)
check('an install placed by hand is never deleted', C.oldInstallVerdict(off, { tracked: false, pinnedByTemplate: false, kept: false }).delete === false)
check('by default an outdated install is deleted, pinned or not', C.oldInstallVerdict(off, { tracked: true, pinnedByTemplate: true, kept: false }).delete === true)
check('a pinned install is kept when the switch is on, and remembered', (v => !v.delete && v.markKept)(C.oldInstallVerdict(on, { tracked: true, pinnedByTemplate: true, kept: false })))
check('it goes once no Template pins it', C.oldInstallVerdict(on, { tracked: true, pinnedByTemplate: false, kept: true }).delete === true)
check('it stays for manual cleanup when that switch is on', C.oldInstallVerdict({ ...on, keepForManualCleanup: true }, { tracked: true, pinnedByTemplate: false, kept: true }).delete === false)
check('an unpinned install that was never kept goes even then', C.oldInstallVerdict({ ...on, keepForManualCleanup: true }, { tracked: true, pinnedByTemplate: false, kept: false }).delete === true)
check('turning the first switch off hands everything back', C.oldInstallVerdict({ ...on, keepPinnedVersions: false, keepForManualCleanup: true }, { tracked: true, pinnedByTemplate: true, kept: true }).delete === true)
const inst = { backendKey: 'llama.cpp', backendType: 'cuda', name: '1000' }
check('a pin names an install by repo, type and version', C.pinNamesInstall({ backendKey: 'llama.cpp', backendType: 'cuda', backendVersion: '1000' }, inst) && !C.pinNamesInstall({ backendKey: 'llama.cpp', backendType: 'vulkan', backendVersion: '1000' }, inst) && !C.pinNamesInstall({ backendKey: 'llama.cpp', backendType: 'cuda', backendVersion: '1100' }, inst))
check('a pin without a repo names a llama.cpp version', C.pinNamesInstall({ backendVersion: '1000' }, inst) && !C.pinNamesInstall({ engine: 'strata', backendVersion: '1000' }, inst))

// ----- Picking what to install -----
check('NVIDIA gets CUDA, below 13 when there is a choice', I.pickEngineType(['cpu', 'vulkan', 'cuda-13.1', 'cuda-12.4'], 'NVIDIA', 'linux') === 'cuda-12.4')
check('only CUDA 13 on offer is still taken', I.pickEngineType(['vulkan', 'cuda-13.1'], 'NVIDIA', 'win32') === 'cuda-13.1')
check('AMD gets ROCm, else Vulkan', I.pickEngineType(['cpu', 'vulkan', 'rocm'], 'AMD', 'linux') === 'rocm' && I.pickEngineType(['cpu', 'vulkan'], 'Advanced Micro Devices AMD', 'win32') === 'vulkan')
check('an unknown GPU gets Vulkan, else CPU', I.pickEngineType(['cpu', 'vulkan'], null, 'linux') === 'vulkan' && I.pickEngineType(['cpu'], null, 'linux') === 'cpu')
check('a Mac gets Metal', I.pickEngineType(['cpu', 'metal'], null, 'darwin') === 'metal')
check('nothing suited falls back to the first on offer', I.pickEngineType(['sycl'], 'NVIDIA', 'linux') === 'sycl' && I.pickEngineType([], 'NVIDIA', 'linux') === null)
check('a named type matches exactly or by family', I.matchEngineType(['cuda-12.4', 'vulkan'], 'cuda') === 'cuda-12.4' && I.matchEngineType(['cuda-12.4', 'vulkan'], 'Vulkan') === 'vulkan' && I.matchEngineType(['vulkan'], 'cuda') === null)

// ----- Benchmark prompts -----
const p1 = B.buildBenchmarkPrompt(2000, 0), p1b = B.buildBenchmarkPrompt(2000, 0), p2 = B.buildBenchmarkPrompt(2000, 1)
check('the same seed gives the same prompt', p1 === p1b)
check('another seed gives another prompt, so runs cannot share a cache', p1 !== p2 && p1.slice(0, 200) !== p2.slice(0, 200))
check('its length follows the size asked (about 4 characters a token)', Math.abs(p1.length / 4 - 2000) < 200, String(p1.length))
check('a larger size is a longer prompt', B.buildBenchmarkPrompt(8000, 0).length > 3.5 * p1.length)
check('it ends with the instruction for a short answer', /Summarize the text above/.test(p1.slice(-80)))
check('a tiny size still gives a prompt', B.buildBenchmarkPrompt(1, 0).length > 10)
check('a measured count refines the ratio', Math.abs(B.refineCharsPerToken('a'.repeat(900), 300) - 3) < 1e-9)
check('the size is clamped and parsed', B.clampPromptTokens('4096') === 4096 && B.clampPromptTokens(0) === null && B.clampPromptTokens('x') === null && B.clampPromptTokens(5e9) === B.BENCHMARK_PROMPT_TOKENS_MAX && B.clampPromptTokens(12.7) === 12)
check('the default prompts are the three the tool always used', B.DEFAULT_BENCHMARK_PROMPTS.length === 3 && B.DEFAULT_BENCHMARK_PROMPTS[0] === 'Hi')

// ----- The marker and git -----
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString()
const clone = path.join(tmp, 'clone')
fs.mkdirSync(clone)
git(clone, 'init', '-q'); git(clone, 'config', 'user.email', 'a@b.c'); git(clone, 'config', 'user.name', 'a')
fs.writeFileSync(path.join(clone, 'f.txt'), 'one'); git(clone, 'add', '.'); git(clone, 'commit', '-qm', 'one')

;(async () => {
  await M.writeInstallMarker(clone, { via: 'clone', version: 'v1', commit: 'abc' })
  check('the marker is written and read back', M.readInstallMarker(clone)?.version === 'v1' && M.isAppInstall(clone))
  check('a clone with only the marker is clean for git status', git(clone, 'status', '--porcelain') === '')
  const clean = await M.installFacts({ path: clone, exe: 'f.txt' })
  check('an untouched clone is not dirty', clean.dirty === false)
  fs.writeFileSync(path.join(clone, 'f.txt'), 'two')
  fs.rmSync(path.join(clone, '.git', 'index.lock'), { force: true })
  const touched = await M.installFacts({ path: clone, exe: 'f.txt' })
  check('an edited clone is dirty with another fingerprint', touched.dirty === true && touched.fingerprint !== clean.fingerprint)
  const twin = path.join(tmp, 'twin')
  fs.cpSync(clone, twin, { recursive: true })
  const same = await M.installFacts({ path: twin, exe: 'f.txt' })
  check('two clones with the same edits have the same fingerprint', same.fingerprint === touched.fingerprint, `${same.fingerprint} ${touched.fingerprint}`)
  await M.setInstallKept(clone, true)
  check('kept is remembered and cleared', M.isKeptInstall(clone) === true && (await M.setInstallKept(clone, false), M.isKeptInstall(clone) === false))
  await M.writeInstallMarker(clone, { via: 'clone', version: 'v2' })
  check('an app install without a marker folder is not one', !M.isAppInstall(path.join(tmp, 'nothing')))

  // ----- Tracked and manual -----
  const legacy = path.join(tmp, 'legacy'); fs.mkdirSync(legacy); fs.writeFileSync(path.join(legacy, '.xlm-source.json'), JSON.stringify({ commit: 'abc' }))
  check('a build made by an older version of the app counts as tracked', M.isAppInstall(legacy))
  await M.setInstallTracking(legacy, false)
  check('it can be taken out of the tracker', !M.isAppInstall(legacy) && M.readInstallMarker(legacy).manual === true && M.readInstallMarker(legacy).via === 'source')
  await M.setInstallTracking(legacy, true)
  check('and handed back', M.isAppInstall(legacy) && M.readInstallMarker(legacy).manual === undefined)
  const byHand = path.join(tmp, 'byhand'); fs.mkdirSync(byHand)
  check('a folder put there by hand is manual', !M.isAppInstall(byHand))
  await M.setInstallTracking(byHand, true)
  check('a manual folder can be tracked: it gets a marker of its own', M.isAppInstall(byHand) && M.readInstallMarker(byHand).via === 'release' && M.readInstallMarker(byHand).version === 'byhand')
  await M.setInstallKept(byHand, true); await M.setInstallTracking(byHand, false)
  check('going manual forgets that it was kept for a Template', M.isKeptInstall(byHand) === false)
  const gitHand = path.join(tmp, 'githand'); fs.cpSync(clone, gitHand, { recursive: true }); fs.rmSync(path.join(gitHand, '.xlm-install.json'), { force: true })
  await M.setInstallTracking(gitHand, true)
  check('tracking a clone marks it a clone and keeps git status empty after a clean-up', M.readInstallMarker(gitHand).via === 'clone')

  const bin = path.join(tmp, 'bin1'); const bin2 = path.join(tmp, 'bin2')
  for (const d of [bin, bin2]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'llama-server'), 'exe'); fs.writeFileSync(path.join(d, 'libx.so'), 'lib') }
  const f1 = await M.installFacts({ path: bin, exe: 'llama-server' }); const f2 = await M.installFacts({ path: bin2, exe: 'llama-server' })
  check('two builds with the same files are identical', f1.fingerprint === f2.fingerprint && !f1.dirty)
  fs.writeFileSync(path.join(bin2, 'libx.so'), 'longer lib')
  fs.utimesSync(path.join(bin2, 'llama-server'), new Date(), new Date(Date.now() + 5000))
  const f3 = await M.installFacts({ path: bin2, exe: 'llama-server' })
  check('a build with a changed file differs', f3.fingerprint !== f1.fingerprint)

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
