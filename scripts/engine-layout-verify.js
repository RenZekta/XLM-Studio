// Verifies where the llama.cpp engines live: all in one folder, <engines>/llama.cpp/<engine folder>/<type>/<version>,
// that an install of the earlier layout is found where it is and moved there by the detection,
// and that everything else stays where it is.
//
//   node scripts/engine-layout-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-layout-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.isAbsolute(entry) ? entry : path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
// One bundle, so that the adoption sees the family the test registers, as it does in the app.
fs.writeFileSync(path.join(tmp, 'entry.ts'), `export * from '${path.join(root, 'src/main/engineFamily').replace(/\\/g, '/')}'\nexport * from '${path.join(root, 'src/main/engineAdopt').replace(/\\/g, '/')}'\n`)
const F = bundle(path.join(tmp, 'entry.ts'), 'family')
const A = F

const touch = (...p) => { fs.mkdirSync(path.dirname(path.join(...p)), { recursive: true }); fs.writeFileSync(path.join(...p), 'x') }
const dir = (...p) => fs.mkdirSync(path.join(...p), { recursive: true })
const exists = (...p) => fs.existsSync(path.join(...p))
const newRoot = () => fs.mkdtempSync(path.join(tmp, 'root-'))
const tracked = [
  { folderName: 'llama.cpp', engine: 'llama.cpp', kind: 'release', repo: 'ggml-org/llama.cpp' },
  { folderName: 'atomic-llama-cpp-turboquant', engine: 'llama.cpp', kind: 'release', repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant' },
  { folderName: 'beellama.cpp', engine: 'llama.cpp', kind: 'release', repo: 'Anbeeld/beellama.cpp' },
  { folderName: 'Strata', engine: 'strata', kind: 'git', repo: 'RenZekta/Strata' },
  { folderName: 'Ares', engine: 'ares', kind: 'git', repo: 'prometheion/ares' }
]
F.setLlamaFamily(tracked)
const deps = (over = {}) => ({ discoverExe: () => null, isNative: () => true, isStrataClone: () => false, cloneOs: () => 'linux', probeVersion: async () => '', isBusy: () => false, ...over })

;(async () => {
  // ----- where an engine folder is -----
  const r = newRoot()
  check('llama.cpp is in llama.cpp/llama.cpp', F.engineDir(r, 'llama.cpp') === path.join(r, 'llama.cpp', 'llama.cpp'))
  check('a fork is in llama.cpp/<fork>', F.engineDir(r, 'atomic-llama-cpp-turboquant') === path.join(r, 'llama.cpp', 'atomic-llama-cpp-turboquant') && F.engineDir(r, 'beellama.cpp') === path.join(r, 'llama.cpp', 'beellama.cpp'))
  check('any other engine has a folder of its own', F.engineDir(r, 'Strata') === path.join(r, 'Strata') && F.engineDir(r, 'Ares') === path.join(r, 'Ares'))
  check('a fork added to the tracker later joins the family', (() => { F.setLlamaFamily([...tracked, { folderName: 'my-fork', engine: undefined }]); const ok = F.engineDir(r, 'my-fork') === path.join(r, 'llama.cpp', 'my-fork'); F.setLlamaFamily(tracked); return ok })())
  check('an engine of another kind with a fork-like name is not in the family', (() => { F.setLlamaFamily([...tracked, { folderName: 'basalt', engine: 'basalt' }]); const ok = F.engineDir(r, 'basalt') === path.join(r, 'basalt'); F.setLlamaFamily(tracked); return ok })())
  check('the names are matched without regard to case', F.isLlamaFamilyFolder('BeeLlama.cpp') && F.isLlamaFamilyFolder('LLAMA.CPP') && !F.isLlamaFamilyFolder('Strata'))

  // ----- an earlier layout is found where it is -----
  const o = newRoot()
  touch(o, 'llama.cpp', 'vulkan', 'b100', 'llama-server')
  touch(o, 'atomic-llama-cpp-turboquant', 'cuda', 'b5', 'llama-server')
  check('an engine of the earlier layout is where it was put', F.engineDir(o, 'llama.cpp') === path.join(o, 'llama.cpp') && F.engineDir(o, 'atomic-llama-cpp-turboquant') === path.join(o, 'atomic-llama-cpp-turboquant'))
  const forks = F.listForkDirs(o)
  check('the earlier layout is listed as it was: llama.cpp and the fork, one each', forks.map(f => f.key).sort().join() === 'atomic-llama-cpp-turboquant,llama.cpp', forks.map(f => f.key).join())

  // ----- the new layout is listed -----
  const n = newRoot()
  touch(n, 'llama.cpp', 'llama.cpp', 'vulkan', 'b100', 'llama-server')
  touch(n, 'llama.cpp', 'atomic-llama-cpp-turboquant', 'cuda', 'b5', 'llama-server')
  touch(n, 'Strata', 'Strata', 'setup.py')
  const nf = F.listForkDirs(n)
  check('the engine folders in llama.cpp are listed, each with its own key and directory', nf.map(f => `${f.key}@${path.relative(n, f.dir)}`).sort().join() === ['Strata@Strata', `atomic-llama-cpp-turboquant@${path.join('llama.cpp', 'atomic-llama-cpp-turboquant')}`, `llama.cpp@${path.join('llama.cpp', 'llama.cpp')}`].sort().join(), nf.map(f => f.key + '@' + path.relative(n, f.dir)).join())
  check('the llama.cpp folder itself is not listed as an engine when it only holds engine folders', !nf.some(f => f.key === 'llama.cpp' && f.dir === path.join(n, 'llama.cpp')))
  check('the engine folders are found in the new place', F.engineDir(n, 'llama.cpp') === path.join(n, 'llama.cpp', 'llama.cpp') && F.engineDir(n, 'atomic-llama-cpp-turboquant') === path.join(n, 'llama.cpp', 'atomic-llama-cpp-turboquant'))

  // ----- a mixed folder: llama.cpp of the earlier layout with a fork already moved -----
  const m = newRoot()
  touch(m, 'llama.cpp', 'vulkan', 'b100', 'llama-server')
  touch(m, 'llama.cpp', 'beellama.cpp', 'cuda', 'b9', 'llama-server')
  const mf = F.listForkDirs(m)
  const mm = mf.find(f => f.dir === path.join(m, 'llama.cpp'))
  check('llama.cpp of the earlier layout is listed beside a fork already inside it, which it leaves out of its own builds', !!mm && mm.exclude.has('beellama.cpp') && mf.some(f => f.key === 'beellama.cpp' && f.dir === path.join(m, 'llama.cpp', 'beellama.cpp')))

  // ----- the detection moves an earlier layout into the new one -----
  const d = newRoot()
  touch(d, 'llama.cpp', 'vulkan', 'b100', 'llama-server')
  touch(d, 'llama.cpp', 'vulkan', '.xlm-backend-type')
  touch(d, 'llama.cpp', 'cuda', 'b100', 'llama-server')
  touch(d, 'llama.cpp', '.work', 'linux', 'source', 'CMakeLists.txt')
  touch(d, 'llama.cpp', '.work', 'linux', 'build', 'CMakeCache.txt')
  touch(d, 'atomic-llama-cpp-turboquant', 'cuda', 'b5', 'llama-server')
  touch(d, 'atomic-llama-cpp-turboquant', '.build', 'CMakeCache.txt')
  touch(d, 'beellama.cpp', 'vulkan', 'b9', 'llama-server')
  touch(d, 'Strata', 'Strata', 'setup.py')
  touch(d, 'Ares', 'ares', 'Cargo.toml')
  touch(d, 'Unrelated', 'file.txt')
  let rep = await A.adoptOldLayout(d, tracked, deps())
  check('llama.cpp type folders go to llama.cpp/llama.cpp', exists(d, 'llama.cpp', 'llama.cpp', 'vulkan', 'b100', 'llama-server') && exists(d, 'llama.cpp', 'llama.cpp', 'cuda', 'b100', 'llama-server') && exists(d, 'llama.cpp', 'llama.cpp', 'vulkan', '.xlm-backend-type') && !exists(d, 'llama.cpp', 'vulkan') && !exists(d, 'llama.cpp', 'cuda'))
  check('its clone goes with it and its build tree is dropped', exists(d, 'llama.cpp', 'llama.cpp', '.work', 'linux', 'source', 'CMakeLists.txt') && !exists(d, 'llama.cpp', 'llama.cpp', '.work', 'linux', 'build'))
  check('a fork goes to llama.cpp/<fork> with its builds, its build tree dropped', exists(d, 'llama.cpp', 'atomic-llama-cpp-turboquant', 'cuda', 'b5', 'llama-server') && !exists(d, 'atomic-llama-cpp-turboquant') && !exists(d, 'llama.cpp', 'atomic-llama-cpp-turboquant', '.build'))
  check('the second fork moves too', exists(d, 'llama.cpp', 'beellama.cpp', 'vulkan', 'b9', 'llama-server') && !exists(d, 'beellama.cpp'))
  check('Strata, Ares and an unknown folder stay where they are', exists(d, 'Strata', 'Strata', 'setup.py') && exists(d, 'Ares', 'ares', 'Cargo.toml') && exists(d, 'Unrelated', 'file.txt'))
  check('what was moved is reported, nothing is in conflict', rep.adopted.length === 5 && rep.conflicts.length === 0 && rep.unchecked.length === 0, JSON.stringify(rep))
  check('the moved engines are found where the layout puts them', F.engineDir(d, 'llama.cpp') === path.join(d, 'llama.cpp', 'llama.cpp') && F.engineDir(d, 'atomic-llama-cpp-turboquant') === path.join(d, 'llama.cpp', 'atomic-llama-cpp-turboquant') && F.listForkDirs(d).map(f => f.key).sort().join() === 'Ares,Strata,Unrelated,atomic-llama-cpp-turboquant,beellama.cpp,llama.cpp')
  rep = await A.adoptOldLayout(d, tracked, deps())
  check('running it again changes nothing', rep.adopted.length === 0 && rep.conflicts.length === 0 && rep.unchecked.length === 0, JSON.stringify(rep))

  // ----- what is not moved -----
  const b = newRoot()
  touch(b, 'atomic-llama-cpp-turboquant', 'cuda', 'b5', 'llama-server')
  touch(b, 'beellama.cpp', 'vulkan', 'b9', 'llama-server')
  rep = await A.adoptOldLayout(b, tracked, deps({ isBusy: p => p === path.join(b, 'atomic-llama-cpp-turboquant') }))
  check('an engine something is running from stays where it is, the others move', exists(b, 'atomic-llama-cpp-turboquant', 'cuda', 'b5') && exists(b, 'llama.cpp', 'beellama.cpp', 'vulkan', 'b9') && rep.adopted.length === 1)
  rep = await A.adoptOldLayout(b, tracked, deps())
  check('once it stops it moves', exists(b, 'llama.cpp', 'atomic-llama-cpp-turboquant', 'cuda', 'b5') && !exists(b, 'atomic-llama-cpp-turboquant'))

  const s = newRoot()
  touch(s, 'atomic-llama-cpp-turboquant', 'cuda', '.staging-123', 'part')
  rep = await A.adoptOldLayout(s, tracked, deps())
  check('an install being staged is not moved', exists(s, 'atomic-llama-cpp-turboquant', 'cuda', '.staging-123') && rep.adopted.length === 0)
  const w = newRoot()
  touch(w, 'beellama.cpp', 'vulkan', 'b9', 'llama-server')
  rep = await A.adoptOldLayout(w, tracked, deps({ isInstalling: () => true }))
  check('nothing is moved while an install or a build is running', exists(w, 'beellama.cpp', 'vulkan', 'b9') && rep.adopted.length === 0)

  const c = newRoot()
  touch(c, 'atomic-llama-cpp-turboquant', 'cuda', 'b5', 'llama-server')
  touch(c, 'llama.cpp', 'atomic-llama-cpp-turboquant', 'cuda', 'b4', 'llama-server')
  touch(c, 'llama.cpp', 'vulkan', 'b100', 'llama-server')
  touch(c, 'llama.cpp', 'llama.cpp', 'vulkan', 'b100', 'llama-server')
  rep = await A.adoptOldLayout(c, tracked, deps())
  check('an engine folder that is already in the new place is not replaced: both stay, it is reported', exists(c, 'atomic-llama-cpp-turboquant', 'cuda', 'b5') && exists(c, 'llama.cpp', 'atomic-llama-cpp-turboquant', 'cuda', 'b4') && rep.conflicts.some(x => x.from === path.join(c, 'atomic-llama-cpp-turboquant')), JSON.stringify(rep))
  check('so is a type folder of llama.cpp that is already in llama.cpp/llama.cpp', exists(c, 'llama.cpp', 'vulkan', 'b100') && rep.conflicts.some(x => x.from === path.join(c, 'llama.cpp', 'vulkan')), JSON.stringify(rep))

  const g = newRoot()
  touch(g, 'beellama.cpp', 'cuda', 'x')
  rep = await A.adoptOldLayout(g, [...tracked.filter(t => t.folderName !== 'beellama.cpp'), { folderName: 'beellama.cpp', engine: 'ares', kind: 'git' }], deps())
  F.setLlamaFamily(tracked)
  check('a git engine is never moved into the llama.cpp folder, even with a family name', exists(g, 'beellama.cpp', 'cuda', 'x') && rep.adopted.length === 0)

  // ----- a loose engine dropped in is placed with the others -----
  const l = newRoot()
  touch(l, 'llama-b8001-bin-vulkan', 'llama-server')
  const found = dd => { const find = x => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { if (e.isFile() && e.name === 'llama-server') return x; if (e.isDirectory()) { const r2 = find(path.join(x, e.name)); if (r2) return r2 } } return null }; const x = find(dd); return x ? { dir: x, exeAbs: path.join(x, 'llama-server'), exeName: 'llama-server' } : null }
  rep = await A.adoptLooseEngines(l, tracked, [], deps({ discoverExe: found, probeVersion: async () => 'version: 8001 (abc)' }))
  check('a loose llama.cpp build is placed in llama.cpp/llama.cpp/<type>/<version>', rep.adopted.length === 1 && exists(l, 'llama.cpp', 'llama.cpp', 'vulkan', 'b8001', 'llama-server'), JSON.stringify(rep))
  const l2 = newRoot()
  touch(l2, 'atomic-llama-cpp-turboquant-linux-cuda', 'llama-server')
  rep = await A.adoptLooseEngines(l2, tracked, [], deps({ discoverExe: found, probeVersion: async () => 'version: 12345 (abc)' }))
  check('a loose fork build is placed in llama.cpp/<fork>/<type>/<version>', rep.adopted.length === 1 && exists(l2, 'llama.cpp', 'atomic-llama-cpp-turboquant', 'cuda', 'b12345', 'llama-server'), JSON.stringify(rep))

  // ----- the source -----
  const src = fs.readFileSync(path.join(root, 'src/main/ipc.ts'), 'utf8') + fs.readFileSync(path.join(root, 'src/main/sourceBuild.ts'), 'utf8')
  check('no path to an engine folder is joined from the engines folder and a folder name any more', !/join\((root\.dir|r\.dir|rootDir|mainBackend), (t|tracked|opts)\.(folderName|backendKey)[,)]/.test(src) && !/join\(root\.dir, backendKey[,)]/.test(src) && !/const forkDir = join\(/.test(fs.readFileSync(path.join(root, 'src/main/sourceBuild.ts'), 'utf8')))

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})().catch(e => { console.log('FAIL  threw: ' + e.stack); process.exit(1) })
