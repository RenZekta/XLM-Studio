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
