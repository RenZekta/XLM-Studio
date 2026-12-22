// Verifies that engines put loose into the engines folder are recognised, checked,
// classified and moved into the app's layout, and that conflicts are reported.
//
//   node scripts/engine-adopt-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-adopt-'))
const out = path.join(tmp, 'adopt.js')
esbuild.buildSync({ entryPoints: [path.join(root, 'src/main/engineAdopt.ts')], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
const A = require(out)

const touch = (...p) => { fs.mkdirSync(path.dirname(path.join(...p)), { recursive: true }); fs.writeFileSync(path.join(...p), '') }
const exists = (...p) => fs.existsSync(path.join(...p))
const native = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
const EXE = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'

function newRoot() { const r = fs.mkdtempSync(path.join(tmp, 'root-')); return r }
function loose(r, name, files) { for (const f of files) touch(r, name, f) }
const tracked = [
  { folderName: 'llama.cpp', engine: 'llama.cpp', kind: 'release', repo: 'ggml-org/llama.cpp' },
  { folderName: 'TurboQuant', engine: 'llama.cpp', kind: 'release', repo: 'x/llama-cpp-turboquant' },
  { folderName: 'Strata', engine: 'strata', kind: 'git', repo: 'RenZekta/Strata' }
]
const baseDeps = (over = {}) => ({
  discoverExe: dir => {
    const find = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isFile() && e.name === EXE) return d; if (e.isDirectory()) { const r = find(path.join(d, e.name)); if (r) return r } } return null }
    const d = find(dir)
    return d ? { dir: d, exeAbs: path.join(d, EXE), exeName: EXE } : null
  },
  isNative: () => true,
  isStrataClone: dir => fs.existsSync(path.join(dir, 'setup.py')) && fs.existsSync(path.join(dir, 'serve', 'server.py')),
  cloneOs: () => native,
  probeVersion: async () => 'version: 8001 (abc1234)',
  isBusy: () => false,
  ...over
})

;(async () => {
  // classification
  const c = fs.mkdtempSync(path.join(tmp, 'cls-'))
  touch(c, 'a', 'ggml-vulkan.dll'); touch(c, 'b', 'ggml-cuda.dll'); touch(c, 'c', 'libggml-hip.so'); touch(c, 'd', EXE)
  check('type: a Vulkan library means vulkan', A.classifyBuildType('whatever', path.join(c, 'a')) === 'vulkan')
  check('type: a CUDA library keeps the toolkit version from the name', A.classifyBuildType('llama-b1-bin-win-cuda-12.4-x64', path.join(c, 'b')) === 'cuda-12.4' && A.classifyBuildType('mybuild', path.join(c, 'b')) === 'cuda')
  check('type: the library wins over a misleading name', A.classifyBuildType('llama-vulkan-build', path.join(c, 'c')) === 'rocm')
  check('type: no GPU library and no hint is cpu', A.classifyBuildType('my-build', path.join(c, 'd')) === 'cpu')
  check('type: no GPU library but a hint in the name is kept', A.classifyBuildType('llama-b1-bin-avx2', path.join(c, 'd')) === 'avx2')
  check('version: the release tag in the name', A.buildVersionOf('llama-b8123-bin-win-vulkan-x64', null) === 'b8123')
  check('version: else what the program prints', A.buildVersionOf('my-build', 'version: 8001 (abc)') === 'b8001')
  check('version: else the folder name', A.buildVersionOf('my-build', 'garbage') === 'my-build')
  check('engine: a fork named in the folder', A.engineFolderFor('llama-turboquant-win-cuda', tracked) === 'TurboQuant' && A.engineFolderFor('llama-b1-bin', tracked) === 'llama.cpp')

  // adoption
  let r = newRoot()
  loose(r, 'llama-b8123-bin-win-vulkan-x64', [EXE, 'ggml-vulkan.dll'])
  loose(r, 'llama-turboquant-cuda-12.4', ['bin/' + EXE, 'bin/ggml-cuda.dll'])
  loose(r, 'plain build', [EXE])
  touch(r, 'Strata-data', 'x'); touch(r, '.hidden', EXE); touch(r, 'Notes', 'readme.txt')
  touch(r, 'llama.cpp', 'vulkan', 'b1', EXE)
  let rep = await A.adoptLooseEngines(r, tracked, ['Strata-data'], baseDeps())
  check('a loose build is moved into <engine>/<type>/<version>', exists(r, 'llama.cpp', 'vulkan', 'b8123', EXE) && !exists(r, 'llama-b8123-bin-win-vulkan-x64'), JSON.stringify(rep))
  check('the type folder gets the marker, so the scan reads it as a type', exists(r, 'llama.cpp', 'vulkan', '.xlm-backend-type'))
  check('a fork build goes under its tracked fork, nested layout kept', exists(r, 'TurboQuant', 'cuda-12.4', 'b8001', 'bin', EXE), JSON.stringify(rep))
  check('a build with no hints becomes a cpu build named by the program version', exists(r, 'llama.cpp', 'cpu', 'b8001', EXE), JSON.stringify(rep))
  check('existing installs, data and unrelated folders are untouched', exists(r, 'llama.cpp', 'vulkan', 'b1', EXE) && exists(r, 'Strata-data', 'x') && exists(r, '.hidden', EXE) && exists(r, 'Notes', 'readme.txt'))
  check('the report lists what was moved', rep.adopted.length === 3 && rep.conflicts.length === 0, JSON.stringify(rep))
  rep = await A.adoptLooseEngines(r, tracked, ['Strata-data'], baseDeps())
  check('a second pass finds nothing to do', rep.adopted.length === 0 && rep.conflicts.length === 0 && rep.unchecked.length === 0, JSON.stringify(rep))

  // conflicts, unchecked, busy
  r = newRoot()
  touch(r, 'llama.cpp', 'vulkan', 'b8123', EXE)
  loose(r, 'llama-b8123-bin-vulkan', [EXE, 'ggml-vulkan.dll'])
  rep = await A.adoptLooseEngines(r, tracked, [], baseDeps())
  check('the same engine, type and version as an existing install is a conflict, left in place', rep.conflicts.length === 1 && rep.adopted.length === 0 && exists(r, 'llama-b8123-bin-vulkan', EXE) && /b8123/.test(rep.conflicts[0].label), JSON.stringify(rep))
  r = newRoot(); loose(r, 'broken-b9000', [EXE])
  rep = await A.adoptLooseEngines(r, tracked, [], baseDeps({ probeVersion: async () => null }))
  check('a program that does not run is not adopted', rep.unchecked.length === 1 && exists(r, 'broken-b9000', EXE) && /did not run/.test(rep.unchecked[0].reason), JSON.stringify(rep))
  rep = await A.adoptLooseEngines(r, tracked, [], baseDeps({ isNative: () => false }))
  check('a build for another system is left alone', rep.unchecked.length === 1 && /another operating system/.test(rep.unchecked[0].reason))
  rep = await A.adoptLooseEngines(r, tracked, [], baseDeps({ isBusy: () => true }))
  check('a folder something runs from is never touched', rep.adopted.length === 0 && rep.unchecked.length === 0 && exists(r, 'broken-b9000', EXE))

  // Strata
  r = newRoot()
  touch(r, 'Strata-main', 'setup.py'); touch(r, 'Strata-main', 'serve', 'server.py')
  rep = await A.adoptLooseEngines(r, tracked, [], baseDeps({ isStrataClone: d => fs.existsSync(path.join(d, 'setup.py')) && fs.existsSync(path.join(d, 'serve', 'server.py')) }))
  const moved = fs.existsSync(path.join(r, 'Strata')) ? fs.readdirSync(path.join(r, 'Strata')) : []
  check('a loose Strata clone becomes this system\'s instance in the Strata folder', rep.adopted.length === 1 && moved.length === 1 && moved[0].startsWith(`Strata-${native}`) && !exists(r, 'Strata-main'), JSON.stringify(rep))
  touch(r, 'Strata-copy', 'setup.py'); touch(r, 'Strata-copy', 'serve', 'server.py')
  rep = await A.adoptLooseEngines(r, tracked, [], baseDeps({ isStrataClone: d => fs.existsSync(path.join(d, 'setup.py')) && fs.existsSync(path.join(d, 'serve', 'server.py')) }))
  check('a second clone for this system is a conflict with the first', rep.conflicts.length === 1 && rep.adopted.length === 0 && exists(r, 'Strata-copy', 'setup.py'), JSON.stringify(rep))
  const noStrata = await A.adoptLooseEngines(newRoot(), tracked.filter(t => t.engine !== 'strata'), [], baseDeps())
  check('nothing to do in an empty folder', noStrata.adopted.length === 0)

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
