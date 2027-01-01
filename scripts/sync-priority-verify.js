// Data Sync, engine priority and the Keep open guard.
//   node scripts/sync-priority-verify.js
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlm-sync-'))
function load(entry) {
  const out = path.join(tmp, entry.replace(/\W/g, '_') + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
let failed = 0
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) failed++ }
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)) }
const read = file => JSON.parse(fs.readFileSync(file, 'utf-8'))

const S = load('src/shared/dataSync.ts')
const a = { id: '1', modelPath: 'D:\\models\\qwen.gguf', backendKey: 'llama.cpp', backendVersion: 'b1', backendType: 'cuda', args: { '--mmproj': 'D:\\models\\mm.gguf', '--ctx-size': 4096 } }
const onA = S.recordHost(a, null, 'win32/a')
const atB = S.applyHost(onA, 'linux/b')
check('a machine new to a Template follows its own build', atB.backendVersion === '' && atB.backendType === null)
const onB = S.recordHost({ ...atB, modelPath: '/m/qwen.gguf', args: { ...atB.args, '--mmproj': '/m/mm.gguf' } }, onA, 'linux/b')
const back = S.applyHost(onB, 'win32/a')
check('each machine gets its own paths and pin back', back.modelPath === a.modelPath && back.args['--mmproj'] === a.args['--mmproj'] && back.backendVersion === 'b1')
check('a model changed elsewhere is not undone', S.applyHost({ ...onB, modelPath: '/m/other.gguf' }, 'win32/a').modelPath === '/m/other.gguf')
check('a removed path stays removed', !('--mmproj' in S.applyHost({ ...onB, args: {} }, 'win32/a').args))
check('shared keys replace local ones, absence included', (() => { const o = S.overlayShared({ theme: 'dark', mainModelFolder: 'x', samplingPresets: [1] }, { theme: 'light' }); return o.theme === 'light' && o.mainModelFolder === 'x' && !('samplingPresets' in o) })())

const D = load('src/main/dataSync.ts')
const app = path.join(tmp, 'app'), folder = path.join(tmp, 'shared')
fs.mkdirSync(folder)
write(path.join(app, 'settings.json'), { theme: 'dark', mainModelFolder: '/own', dataSync: { enabled: true, folder } })
write(path.join(app, 'templates', '1.json'), a)
check('an enabled folder becomes the data root', D.initDataSync(app) === folder)
const seeded = read(path.join(folder, 'templates', '1.json'))
check('an empty folder receives the Templates, noted for this machine', seeded.hosts?.[D.machineId()]?.modelPath === a.modelPath)
check('only shared settings are copied', read(path.join(folder, 'settings.json')).theme === 'dark' && !('mainModelFolder' in read(path.join(folder, 'settings.json'))))
write(path.join(folder, 'templates', '1.json'), { ...seeded, name: 'theirs' })
write(path.join(app, 'templates', '2.json'), a)
D.initDataSync(app)
check('a folder with data is used as it is', read(path.join(folder, 'templates', '1.json')).name === 'theirs' && !fs.existsSync(path.join(folder, 'templates', '2.json')))
check('this system\'s own data is untouched', !('hosts' in read(path.join(app, 'templates', '1.json'))))
write(path.join(app, 'settings.json'), { dataSync: { enabled: true, folder: path.join(tmp, 'unplugged') } })
check('a missing folder falls back to local data', D.initDataSync(app) === app && !D.syncActive())

const E = load('src/shared/engines.ts')
const def = (id, extra) => ({ id, label: id, kind: 'generic', install: 'git', caps: {}, ...extra })
E.registerCardEngines([def('ares', { priority: 10, architectures: ['qwen35'] }), def('plain', {})], { strata: 20 })
const meta = { architecture: 'qwen35', strata: { kind: 'known' } }
const ids = (m, built) => E.preferredEnginesFor(m, '/m.gguf', built).map(e => e.id).join()
check('the higher priority comes first', ids(meta) === 'strata,ares')
check('a ranked engine is preferred only for its architectures', ids({ architecture: 'llama' }) === '')
check('the installed build\'s own list wins over the card\'s', ids({ architecture: 'llama' }, { ares: ['llama'] }) === 'ares')
const C = load('src/shared/engineCard.ts')
for (const [name, want] of [['ares', 10], ['strata', 20]]) {
  const v = C.validateEngineCard(read(path.join(root, 'resources', 'engine-cards', `${name}.json`)), { native: name === 'strata' })
  check(`${name}.json is valid with priority ${want}`, v.card?.priority === want && v.warnings.length === 0)
}

const shipped = Object.fromEntries(['ares', 'radiance', 'basalt', 'caldera'].map(name => {
  const v = C.validateEngineCard(read(path.join(root, 'resources', 'engine-cards', `${name}.json`)))
  check(`${name}.json is valid for format selection`, v.card !== null && v.warnings.length === 0, v.errors.join('; '))
  return [name, v.card]
}))
E.registerCardEngines(Object.values(shipped).map(C.cardToEngineDef), { strata: 20 })
const formatIds = (file, architecture = 'qwen4exp') => E.preferredEnginesFor({ architecture }, file, { ares: ['qwen4exp'] }).map(e => e.id)
const fitIds = (file, architecture = 'qwen4exp') => E.preferredEnginesFor({ architecture }, file, { ares: [] }).map(e => e.id)
check('Radiance has priority 100 and accepts RAD and GGUF', E.ENGINES.radiance.priority === 100 && E.engineAcceptsModel('radiance', null, '/m/a.rad') && E.engineAcceptsModel('radiance', null, '/m/a.gguf'))
check('Ares is model-specific and GGUF-only', E.ENGINES.ares.kind === 'model-specific' && !E.engineAcceptsModel('ares', { architecture: 'qwen4exp' }, '/m/a.rad') && E.engineAcceptsModel('ares', { architecture: 'qwen4exp' }, '/m/a.gguf'))
check('Strata rejects RAD even with a positive verdict', !E.engineAcceptsModel('strata', { strata: { kind: 'known' } }, '/m/a.rad'))
check('RAD selects only Radiance', formatIds('/m/a.rad').join() === 'radiance')
check('Radiance wins GGUF by priority', formatIds('/m/a.gguf')[0] === 'radiance')
check('Ares still requires a matching architecture', !formatIds('/m/a.gguf', 'other').includes('ares'))
check('Basalt formats exclude GGUF engines', formatIds('/m/a.basalt').includes('basalt') && formatIds('/m/a.basalt').includes('caldera') && !formatIds('/m/a.basalt').includes('ares') && !formatIds('/m/a.basalt').includes('radiance'))
check('unknown GPU detection leaves format selection intact', formatIds('/m/a.rad').join() === 'radiance')
E.setGpuScores({ cuda: 3, rocm: 0 })
check('NVIDIA excludes ROCm-only engines', !formatIds('/m/a.rad').includes('radiance') && !formatIds('/m/a.gguf').includes('radiance') && formatIds('/m/a.basalt').includes('basalt') && !formatIds('/m/a.basalt').includes('caldera'))
check('NVIDIA also keeps a multi-SDK engine eligible', formatIds('/m/a.gguf').includes('ares'))
E.setGpuScores({ cuda: 0, rocm: 2 })
check('AMD excludes CUDA-only engines', formatIds('/m/a.rad').includes('radiance') && formatIds('/m/a.basalt').includes('caldera') && !formatIds('/m/a.basalt').includes('basalt'))
check('AMD also keeps a multi-SDK engine eligible', formatIds('/m/a.gguf').includes('ares'))
const cudaGGUF = def('cuda-gguf', { priority: 1, modelExtensions: ['.gguf'], card: { engine: { sdk: 'cuda' }, launch: {} } })
E.registerCardEngines([...Object.values(shipped).map(C.cardToEngineDef), cudaGGUF], { strata: 20 })
E.setGpuScores({ cuda: 3, rocm: 2 })
check('RTX 50 beats RX 70 before engine priority', fitIds('/m/a.gguf')[0] === 'cuda-gguf')
E.setGpuScores({ cuda: 2, rocm: 2 })
check('NVIDIA wins an equal GPU-fit tie', fitIds('/m/a.gguf')[0] === 'cuda-gguf')
E.setGpuScores({ cuda: 1, rocm: 2 })
check('a better AMD fit wins with both vendors', fitIds('/m/a.gguf')[0] === 'radiance')
check('a multi-SDK engine uses the better GPU fit', E.gpuFit(E.ENGINES.ares) === 2)
E.setGpuScores({ cuda: 3, rocm: 2 })
check('a multi-SDK engine keeps the NVIDIA tie adjustment', E.gpuFit(E.ENGINES.ares) === 3.1)

async function guard() {
  if (process.platform === 'win32') return
  const { POSIX_GUARD } = load('src/shared/watchdog.ts')
  const script = path.join(tmp, 'watchdog.sh'), marker = path.join(tmp, 'armed'), out = path.join(tmp, 'reopened')
  fs.writeFileSync(script, POSIX_GUARD)
  const run = async quit => {
    fs.rmSync(out, { force: true })
    const victim = spawn('sleep', ['30'])
    fs.writeFileSync(marker, String(victim.pid))
    const g = spawn(fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', [script, marker, String(victim.pid), '/usr/bin/touch', out], { env: { ...process.env, XLM_WD_STREAK: '' } })
    if (quit) fs.unlinkSync(marker)
    setTimeout(() => victim.kill('SIGKILL'), 500)
    await new Promise(r => g.on('exit', r))
    return fs.existsSync(out)
  }
  check('a killed app is reopened', await run(false))
  check('an app that quit stays closed', !(await run(true)))
}
guard().then(() => { console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed'); process.exit(failed ? 1 : 0) })
