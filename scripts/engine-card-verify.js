// Verifies the engine card format: validation, argument building, the engine
// registry and the card loader.
//
//   node scripts/engine-card-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
const cardDetect = card => !!card.engine.detect && card.engine.detect.files.length > 0 && (card.engine.detect.repo ?? []).length > 0
const pending = []
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'card-verify-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const C = bundle('src/shared/engineCard.ts', 'card')
const E = bundle('src/shared/engines.ts', 'engines')
const L = bundle('src/main/engineCards.ts', 'loader')
const TM = bundle('src/shared/trackedMerge.ts', 'merge')
const R = bundle('src/shared/cardReport.ts', 'report')

const base = () => ({
  cardVersion: 1, id: 'my-engine', label: 'My Engine', engine: { detect: { files: ['run'] }, folder: 'MyEngine' },
  launch: {
    file: { windows: 'start.bat', default: 'start.sh' },
    argv: ['--model', '{model}', '--port', '{port}', ['--host', '{host}'], ['--api-key', '{apiKey}'], '{params}']
  },
  params: { categories: [{ name: 'Generation', commands: [
    { arg: '--context', label: 'Context', description: 'Tokens kept in context.', type: 'number', min: 256, max: 4096 },
    { arg: '--fa', label: 'Flash attention', description: 'Faster attention.', type: 'boolean', offArg: '--no-fa' },
    { arg: '--warm', label: 'Warm up', description: 'Warm up at start.', type: 'boolean' },
    { arg: '--kv', label: 'KV', description: 'Cache type.', type: 'select', options: ['f16', 'q8_0'], format: 'equals' }
  ] }] }
})
const errorsOf = mutate => { const c = base(); mutate(c); return C.validateEngineCard(c).errors }
const forkBase = () => ({ cardVersion: 1, id: 'my-fork', label: 'My Fork', extends: 'llama.cpp', source: { repo: 'someone/llama.cpp', branch: 'main' },
  params: { categories: [{ name: 'Fork', commands: [{ arg: '--fork-flag', label: 'Fork flag', type: 'boolean' }] }] } })

// ----- validation -----
const ok = C.validateEngineCard(base())
check('a complete card is valid', ok.card && ok.errors.length === 0, ok.errors.join('; '))
const noDesc = base(); delete noDesc.params.categories[0].commands[0].description
check('a missing field description is filled in', C.validateEngineCard(noDesc).card.params.categories[0].commands[0].description === '')
check('not an object', C.validateEngineCard([]).card === null)
check('cardVersion from a newer app is refused', errorsOf(c => { c.cardVersion = 2 }).some(e => /newer/.test(e)))
check('built-in id is refused', errorsOf(c => { c.id = 'strata' }).some(e => /built-in/.test(e)))
check('bad id characters are refused', errorsOf(c => { c.id = 'My Engine' }).length > 0)
check('absolute launcher is refused', errorsOf(c => { c.launch.file = 'C:\\x\\start.bat' }).length > 0)
check('launcher outside the folder is refused', errorsOf(c => { c.launch.file = '../start.bat' }).length > 0)
check('unknown placeholder is refused', errorsOf(c => { c.launch.argv.push('{nope}') }).some(e => /nope/.test(e)))
check('{params} inside a larger argument is refused', errorsOf(c => { c.launch.argv.push('x{params}') }).length > 0)
check('bad ready regex is refused', errorsOf(c => { c.launch.ready = { log: '(' } }).length > 0)
check('ready path must start with /', errorsOf(c => { c.launch.ready = { http: 'health' } }).length > 0)
check('json metrics are not offered', errorsOf(c => { c.launch.metrics = { format: 'json' } }).length > 0)
check('duplicate parameter is refused', errorsOf(c => { c.params.categories[0].commands.push({ arg: '--fa', label: 'x', type: 'boolean' }) }).some(e => /twice/.test(e)))
check('reserved __ parameter is refused', errorsOf(c => { c.params.categories[0].commands.push({ arg: '__x', label: 'x', type: 'string' }) }).length > 0)
check('select needs options', errorsOf(c => { c.params.categories[0].commands.push({ arg: '--s', label: 's', type: 'select' }) }).length > 0)
check('offArg is for booleans only', errorsOf(c => { c.params.categories[0].commands[0].offArg = '--x' }).length > 0)
check('reserved folder is refused', errorsOf(c => { c.engine.folder = 'Strata-data' }).length > 0)
check('folder with a path separator is refused', errorsOf(c => { c.engine.folder = 'a/b' }).length > 0)
const warned = (() => { const c = base(); c.extra = 1; return C.validateEngineCard(c) })()
check('an unknown key warns but loads', warned.card && warned.warnings.length === 1)

// ----- launcher file -----
const card = ok.card
check('windows launcher', C.cardLauncherFile(card, 'win32') === 'start.bat')
check('linux falls back to default', C.cardLauncherFile(card, 'linux') === 'start.sh')
check('a string launcher serves every platform', C.cardLauncherFile({ launch: { file: 'run' } }, 'darwin') === 'run')

// ----- arguments -----
const input = { modelPath: 'D:\\m\\a.gguf', port: 8081, engineDir: 'E', args: {} }
let built = C.buildCardArgv(card, input)
check('unset host and key groups are left out', JSON.stringify(built.argv) === JSON.stringify(['--model', 'D:\\m\\a.gguf', '--port', '8081']), JSON.stringify(built))
built = C.buildCardArgv(card, { ...input, host: '0.0.0.0', apiKey: 'k' })
check('set host and key groups are kept', built.argv.join(' ') === '--model D:\\m\\a.gguf --port 8081 --host 0.0.0.0 --api-key k')
built = C.buildCardArgv(card, { ...input, args: { '--host': '127.0.0.1', '--context': 4096, '--fa': false, '--warm': true, '--kv': 'q8_0' } })
check('Template host feeds {host}', built.argv.includes('127.0.0.1'))
check('params expand in card order with offArg, bare flags and =', built.argv.slice(-5).join(' ') === '--context 4096 --no-fa --warm --kv=q8_0', built.argv.join(' '))
built = C.buildCardArgv(card, { ...input, args: { '--warm': false, '--context': '' } })
check('false without offArg and empty values send nothing', !built.argv.includes('--warm') && !built.argv.includes('--context'))
check('a missing model is reported', 'error' in C.buildCardArgv(card, { ...input, modelPath: '' }))
check('cardReservedFlags: the flags the launch gives Template values', [...C.cardReservedFlags(card)].sort().join() === '--api-key,--host,--model,--port', [...C.cardReservedFlags(card)].join())
const ownFlags = { ...card, launch: { ...card.launch, argv: ['-m', '{model}', '-p', '{port}', '--no-browser', '--name={name}', '--threads', '4', '{params}'] } }
check('cardReservedFlags: each card names its own (-m, -p, --name=), fixed words are not reserved', [...C.cardReservedFlags(ownFlags)].sort().join() === '--name,-m,-p', [...C.cardReservedFlags(ownFlags)].join())
built = C.buildCardArgv(ownFlags, { ...input, args: { __customArgs: '-p 1 --port 2 --name x --threads 9' } })
check('Custom Arguments drop the card\'s own reserved flags and pass the others, including llama.cpp\'s --port when the card does not use it',
  built.argv.join(' ').endsWith('--port 2 --threads 9') && !built.argv.includes('x') && !built.argv.includes('-p 1'), built.argv.join(' '))
const noModel = { ...card, launch: { ...card.launch, argv: ['--port', '{port}'] } }
check('a card that never uses the model does not need one', !('error' in C.buildCardArgv(noModel, { ...input, modelPath: '' })))
check('env placeholders fill', C.cardEnv({ launch: { env: { A: '{modelDir}|{port}' } } }, input).A === 'D:\\m|8081')

// ----- registry -----
E.registerCardEngines([C.cardToEngineDef(card)])
check('a card engine is registered', E.isEngineId('my-engine') && E.ENGINE_IDS.includes('my-engine'))
check('a card engine is generic and local', E.ENGINES['my-engine'].kind === 'generic' && E.ENGINES['my-engine'].install === 'local')
check('built-ins stay', E.ENGINE_IDS[0] === 'llama.cpp' && E.ENGINE_IDS[1] === 'strata')
check('an unknown id is kept, not turned into llama.cpp', E.engineOf({ engine: 'gone' }) === 'gone')
check('an unknown id reads as missing', E.engineDef('gone').missing === true)
check('no engine means llama.cpp', E.engineOf({}) === 'llama.cpp')
check('generic engines accept any model', E.engineAcceptsModel('my-engine', null))
E.registerCardEngines([])
check('registering again removes old card engines', !E.isEngineId('my-engine') && E.ENGINE_IDS.length === 2)
E.registerCardEngines([C.cardToEngineDef({ ...card, id: 'llama.cpp' })])
check('a card cannot take a built-in id', E.ENGINE_IDS.length === 2)

// ----- fork cards -----
const fErr = m => { const c = forkBase(); m(c); return C.validateEngineCard(c).errors }
const fv = C.validateEngineCard(forkBase())
check('a fork card is valid and is not an engine card', fv.fork && !fv.card && fv.errors.length === 0, fv.errors.join('; '))
check('fork: only llama.cpp can be extended', fErr(c => { c.extends = 'vllm' }).length > 0)
check('fork: source is required', fErr(c => { delete c.source }).length > 0)
check('fork: repo must be owner/repo', fErr(c => { c.source.repo = 'nope' }).length > 0)
check('fork: a branch cannot hold spaces', fErr(c => { c.source.branch = 'a b' }).length > 0)
check('fork: launch is refused', fErr(c => { c.launch = {} }).some(e => /launch/.test(e)))
check('fork: engine is refused', fErr(c => { c.engine = { folder: 'x' } }).some(e => /engine/.test(e)))
check('fork: parameters are checked like an engine card', fErr(c => { c.params.categories[0].commands.push({ arg: '--fork-flag', label: 'x', type: 'boolean' }) }).some(e => /twice/.test(e)))
check('fork: a built-in id is refused', fErr(c => { c.id = 'strata' }).length > 0)
check('fork: defaultOptions must be lists of strings', fErr(c => { c.defaultOptions = { '--x': 'q4' } }).length > 0)
check('fork: params and defaultOptions are optional', C.validateEngineCard({ cardVersion: 1, id: 'f', label: 'F', extends: 'llama.cpp', source: { repo: 'a/b' } }).errors.length === 0)

const folderFor = (repo, taken, branch) => { let n = repo.split('/')[1] + (branch ? '@' + branch : ''); while (taken.has(n.toLowerCase())) n += '_'; return n }
const f1 = fv.fork
let m = TM.mergeCardEntries([], { forks: [f1], engines: [] }, folderFor)
check('merge: a fork card adds a tracker entry', m.length === 1 && m[0].id === 'card-my-fork' && m[0].fromCard === 'my-fork' && m[0].repo === 'someone/llama.cpp' && m[0].branch === 'main' && m[0].isDefault === false && m[0].extraCommands[0].name === 'Fork', JSON.stringify(m))
check('merge: the folder comes from the repo and branch', m[0].folderName === 'llama.cpp@main', m[0].folderName)
check('merge: running it again changes nothing', JSON.stringify(TM.mergeCardEntries(m, { forks: [f1], engines: [] }, folderFor)) === JSON.stringify(m))
const user = { id: 'user-1', repo: 'Someone/Llama.cpp', branch: 'main', name: 'mine', folderName: 'my-folder', isDefault: false }
m = TM.mergeCardEntries([user], { forks: [f1], engines: [] }, folderFor)
check('merge: a hand-made entry for the same repo and branch is taken over in place', m.length === 1 && m[0].id === 'user-1' && m[0].folderName === 'my-folder' && m[0].fromCard === 'my-fork')
check('merge: an entry follows its card away', TM.mergeCardEntries([{ ...user, fromCard: 'my-fork' }], { forks: [], engines: [] }, folderFor).length === 0)
m = TM.mergeCardEntries(TM.mergeCardEntries([], { forks: [f1], engines: [] }, folderFor), { forks: [{ ...f1, label: 'Renamed', source: { repo: f1.source.repo }, params: undefined }], engines: [] }, folderFor)
check('merge: a changed card updates the entry (name, no branch, no parameters)', m.length === 1 && m[0].name === 'Renamed' && m[0].branch === undefined && m[0].extraCommands === undefined && m[0].id === 'card-my-fork', JSON.stringify(m))
const builtIn = { id: 'llama-cpp', repo: 'ggml-org/llama.cpp', name: 'llama.cpp', folderName: 'llama.cpp', isDefault: true }
m = TM.mergeCardEntries([builtIn], { forks: [{ ...f1, source: { repo: 'ggml-org/llama.cpp' } }], engines: [] }, folderFor)
check('merge: a card for a built-in entry is left out', m.length === 1 && m[0].id === 'llama-cpp')
{
  const shipped = id => C.validateEngineCard(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources', 'engine-cards', id + '.json'), 'utf-8')))
  const tq = shipped('turboquant')
  const bee = shipped('beellama')
  check('built-in forks: the shipped TurboQuant and BeeLlama cards are valid fork cards', tq.fork && bee.fork && tq.errors.length === 0 && bee.errors.length === 0 && tq.warnings.length === 0 && bee.warnings.length === 0, [...tq.errors, ...bee.errors, ...tq.warnings, ...bee.warnings].join('; '))
  check('built-in forks: KV types of the target and draft caches, and BeeLlama\'s own parameters',
    tq.fork.defaultOptions['--cache-type-k'].includes('turbo3') && tq.fork.defaultOptions['--spec-draft-type-v'].includes('turbo4') &&
    bee.fork.defaultOptions['--cache-type-v'].includes('kvarn4') && bee.fork.defaultOptions['--spec-draft-type-k'].includes('q2_0') &&
    bee.fork.params.categories.flatMap(c => c.commands).some(c => c.arg === '--kv-tail-tokens') && !tq.fork.params)
  const defaults = [
    { id: 'atomic-llama-cpp-turboquant', repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant', name: 'atomic-llama-cpp-turboquant', folderName: 'atomic-llama-cpp-turboquant', isDefault: true, defaultOptions: { '--stale': ['x'] }, extraCommands: [{ name: 'Old', commands: [] }] },
    { id: 'beellama-cpp', repo: 'Anbeeld/beellama.cpp', name: 'beellama.cpp', folderName: 'beellama.cpp', isDefault: true }
  ]
  const merged = TM.mergeCardEntries(defaults, { forks: [tq.fork, bee.fork], engines: [], builtinForks: new Set(['turboquant', 'beellama']) }, folderFor)
  check('built-in forks: the built-in entries keep their id, folder and default flag and take their parameters from the cards',
    merged.length === 2 && merged.every(t => t.isDefault && !t.fromCard) && merged[0].folderName === 'atomic-llama-cpp-turboquant' && merged[1].id === 'beellama-cpp' &&
    merged[0].defaultOptions['--cache-type-k'].includes('turbo2') && merged[0].defaultOptions['--stale'] === undefined && merged[0].extraCommands === undefined &&
    merged[1].extraCommands.some(c => c.name === 'KV Cache') && merged[1].defaultOptions['--cache-type-k'].includes('kvarn2'), JSON.stringify(merged.map(t => Object.keys(t))))
  const other = TM.mergeCardEntries(defaults, { forks: [tq.fork, bee.fork], engines: [] }, folderFor)
  check('built-in forks: a fork card that is not shipped with the app does not touch a built-in entry', other[1].extraCommands === undefined && other[0].extraCommands !== undefined)
}
m = TM.mergeCardEntries([{ id: 'x', repo: 'a/b', name: 'b', folderName: 'llama.cpp@main', isDefault: false }], { forks: [f1], engines: [] }, folderFor)
check('merge: a new entry gets a free folder name', m.length === 2 && m[1].folderName === 'llama.cpp@main_', m.map(t => t.folderName).join())

// ----- release (prebuilt downloads) -----
const relBase = () => ({ ...base(), source: { repo: 'someone/eng', branch: 'main' }, release: { assets: { windows: 'eng-.*-win.*\\.zip', linux: ['eng-.*-linux.*\\.tar\\.gz', 'eng-linux'] } } })
const relErrors = mutate => { const c = relBase(); mutate(c); return C.validateEngineCard(c).errors }
const relOk = C.validateEngineCard(relBase())
check('release: a card with source and release assets is valid', relOk.card && relOk.errors.length === 0 && !!relOk.card.release, relOk.errors.join('; '))
check('release: a single pattern becomes a list', relOk.card.release.assets.windows.length === 1 && relOk.card.release.assets.linux.length === 2)
check('release: it needs source', relErrors(c => { delete c.source }).some(e => /needs "source"/.test(e)))
check('release: an empty assets object is refused', relErrors(c => { c.release = { assets: {} } }).length > 0)
check('release: an unknown platform is refused', relErrors(c => { c.release.assets.beos = 'x' }).some(e => /unknown platform/.test(e)))
check('release: a bad regular expression is refused', relErrors(c => { c.release.assets.linux = '(' }).some(e => /regular expression/.test(e)))
check('release: an empty pattern is refused', relErrors(c => { c.release.assets.linux = [''] }).length > 0)
check('release: an unknown key is only a warning', C.validateEngineCard({ ...relBase(), release: { assets: { linux: 'x' }, extra: 1 } }).warnings.some(w => /release: unknown key/.test(w)))
const assetList = [{ name: 'eng-1.0-macos.zip' }, { name: 'eng-1.0-win-x64.ZIP' }, { name: 'eng-1.0-linux-x64.tar.gz' }, { name: 'eng-linux' }]
check('release: the pattern of the platform picks the asset, ignoring case', C.pickCardAsset(relOk.card, 'win32', assetList)?.name === 'eng-1.0-win-x64.ZIP')
check('release: patterns are tried in order', C.pickCardAsset(relOk.card, 'linux', [{ name: 'eng-linux' }, { name: 'eng-1.0-linux.tar.gz' }])?.name === 'eng-1.0-linux.tar.gz')
check('release: a platform without patterns picks nothing', C.pickCardAsset(relOk.card, 'darwin', assetList) === null)
check('release: default patterns serve every platform without its own', C.pickCardAsset({ ...relOk.card, release: { assets: { default: 'macos' } } }, 'darwin', assetList)?.name === 'eng-1.0-macos.zip')
const cIm = relOk.card
check('install mode: a card without releases only builds', C.cardInstallMode(base(), {}, 'binary') === 'source')
check('install mode: downloading is the default when releases are offered', C.cardInstallMode(cIm, { fromCard: 'my-engine' }) === 'binary')
check('install mode: Build from Source can be chosen', C.cardInstallMode(cIm, { fromCard: 'my-engine' }, 'source') === 'source')
check('install mode: a hand-added branch can only be built', C.cardInstallMode(cIm, { branch: 'dev' }, 'binary') === 'source')
check('install mode: the card\'s own branch can still be downloaded', C.cardInstallMode(cIm, { branch: 'main', fromCard: 'my-engine' }, 'binary') === 'binary')

// ----- tracker entries of engine cards -----
{
  const ec = ok.card && C.validateEngineCard({ ...base(), source: { repo: 'someone/eng', branch: 'main' } }).card
  const handMade = { id: 'eng-someone-x', repo: 'someone/eng', name: 'eng', folderName: 'eng-someone', isDefault: false }
  let t = TM.mergeCardEntries([], { forks: [], engines: [ec] }, folderFor)
  check('engine entry: a card with a source adds a git entry in the card\'s folder', t.length === 1 && t[0].engine === 'my-engine' && t[0].kind === 'git' && t[0].folderName === 'MyEngine' && t[0].fromCard === 'my-engine' && t[0].branch === 'main', JSON.stringify(t))
  check('engine entry: a card without a source adds nothing', TM.mergeCardEntries([], { forks: [], engines: [ok.card] }, folderFor).length === 0)
  check('engine entry: running it again changes nothing', JSON.stringify(TM.mergeCardEntries(t, { forks: [], engines: [ec] }, folderFor)) === JSON.stringify(t))
  t = TM.mergeCardEntries([handMade], { forks: [], engines: [ec] }, folderFor)
  check('engine entry: a llama.cpp entry for the same repo is not touched', t.length === 2 && t.some(x => x.id === 'eng-someone-x' && x.folderName === 'eng-someone' && !x.engine), JSON.stringify(t))
  const claimed = { ...handMade, engine: 'my-engine', kind: 'git' }
  t = TM.mergeCardEntries([claimed], { forks: [], engines: [ec] }, folderFor)
  check('engine entry: an entry that already names the engine is taken over in place, keeping its folder', t.length === 1 && t[0].id === 'eng-someone-x' && t[0].folderName === 'eng-someone' && t[0].fromCard === 'my-engine', JSON.stringify(t))
  const branch = { id: 'b', repo: 'someone/eng', name: 'My Engine (dev)', folderName: 'eng-someone@dev', isDefault: false, branch: 'dev', engine: 'my-engine', kind: 'git' }
  t = TM.mergeCardEntries([branch], { forks: [], engines: [ec] }, folderFor)
  check('engine entry: a branch of the engine added by hand keeps its own entry and folder', t.length === 2 && t.some(x => x.id === 'b' && x.folderName === 'eng-someone@dev') && t.some(x => x.fromCard === 'my-engine' && x.folderName === 'MyEngine'), JSON.stringify(t))
  const fork = { id: 'f', repo: 'other/eng-fork', name: 'eng-fork', folderName: 'eng-fork-other', isDefault: false, engine: 'my-engine', kind: 'git' }
  t = TM.mergeCardEntries([fork], { forks: [], engines: [ec] }, folderFor)
  check('engine entry: a fork of the engine (another repo) is left alone', t.length === 2 && t.some(x => x.id === 'f' && x.folderName === 'eng-fork-other'))
  check('engine entry: an entry follows its card away', TM.mergeCardEntries(TM.mergeCardEntries([], { forks: [], engines: [ec] }, folderFor), { forks: [], engines: [] }, folderFor).length === 0)
  t = TM.mergeCardEntries([{ id: 'x', repo: 'a/b', name: 'b', folderName: 'MyEngine', isDefault: false }], { forks: [], engines: [ec] }, folderFor)
  check('engine entry: a folder taken by another entry is not shared', t.length === 2 && t[1].folderName !== 'MyEngine', JSON.stringify(t))
  const both = TM.mergeCardEntries([], { forks: [f1], engines: [ec] }, folderFor)
  check('engine entry: fork cards and engine cards merge together', both.length === 2 && both.some(x => x.fromCard === 'my-fork') && both.some(x => x.fromCard === 'my-engine'))
}

// ----- scanning an engine folder: builds, clones and downloaded releases -----
{
  const eng = path.join(tmp, 'rel-engines')
  const card = C.validateEngineCard({ ...base(), id: 'rel-eng', engine: { detect: { files: ['run'] }, folder: 'RelEng' }, launch: { file: ['target/release/eng', 'eng'], argv: ['--model', '{model}'] } }).card
  const dir = path.join(eng, 'RelEng')
  fs.mkdirSync(path.join(dir, 'clone', 'target', 'release'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'clone', 'target', 'release', 'eng'), '')
  fs.mkdirSync(path.join(dir, 'release', 'v1.2.0'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'release', '.xlm-backend-type'), '')
  fs.writeFileSync(path.join(dir, 'release', 'v1.2.0', 'eng'), '')
  fs.mkdirSync(path.join(dir, 'release', 'v1.0.0'), { recursive: true })
  const found = L.scanCardEngine(card, 'Rel Eng', dir, 'RelEng', eng, 0, false)
  const rel = found.find(v => v.name === 'v1.2.0')
  check('scan: a downloaded release in a type folder is a version with its type', !!rel && rel.backendType === 'release' && rel.exe === 'eng' && rel.path === path.join(dir, 'release', 'v1.2.0'), JSON.stringify(found))
  check('scan: a release without the launcher is not listed', !found.some(v => v.name === 'v1.0.0'))
  check('scan: a built clone is still listed beside it, with no type', found.some(v => v.name === 'clone' && v.backendType === null && v.exe === 'target/release/eng'))
  check('scan: the type folder itself is not a version', !found.some(v => v.name === 'release'))
}

// ----- engine.platforms (systems the engine runs on) -----
{
  const plat = (platforms, extra = {}) => ({ ...base(), engine: { detect: { files: ['run'] }, folder: 'MyEngine', ...(platforms ? { platforms } : {}) }, ...extra })
  const linuxOnly = C.validateEngineCard(plat(['linux']))
  check('platforms: a card for one system is valid', !!linuxOnly.card && linuxOnly.errors.length === 0, linuxOnly.errors.join('; '))
  check('platforms: it is kept on the card', JSON.stringify(linuxOnly.card.engine.platforms) === '["linux"]')
  check('platforms: left out means every system', C.cardPlatforms(C.validateEngineCard(plat(null)).card).length === 3 && C.cardPlatformsLabel(C.validateEngineCard(plat(null)).card) === null)
  check('platforms: all three is the same as none', C.cardPlatformsLabel(C.validateEngineCard(plat(['windows', 'macos', 'linux'])).card) === null)
  check('platforms: the label of one system', C.cardPlatformsLabel(linuxOnly.card) === 'Linux only')
  check('platforms: the label of two systems', C.cardPlatformsLabel(C.validateEngineCard(plat(['macos', 'windows'])).card) === 'Windows and macOS')
  check('platforms: support is asked with Node names', C.cardSupportsPlatform(linuxOnly.card, 'linux') && !C.cardSupportsPlatform(linuxOnly.card, 'win32') && !C.cardSupportsPlatform(linuxOnly.card, 'darwin'))
  check('platforms: an unknown system is not supported', !C.cardSupportsPlatform(linuxOnly.card, 'freebsd'))
  check('platforms: a card without them runs on every system', C.cardSupportsPlatform(C.validateEngineCard(plat(null)).card, 'darwin'))
  check('platforms: the message names the systems', /Linux only/.test(C.cardUnsupportedMessage(linuxOnly.card)) && /cannot be installed or run/.test(C.cardUnsupportedMessage(linuxOnly.card)))
  check('platforms: an empty list is refused', C.validateEngineCard(plat([])).errors.some(e => /engine.platforms/.test(e)))
  check('platforms: an unknown system is refused', C.validateEngineCard(plat(['beos'])).errors.some(e => /engine.platforms/.test(e)))
  check('platforms: "default" is not a system', C.validateEngineCard(plat(['default'])).errors.some(e => /engine.platforms/.test(e)))
  check('platforms: a string instead of a list is refused', C.validateEngineCard(plat('linux')).errors.some(e => /engine.platforms/.test(e)))
  check('platforms: a system listed twice is a warning', C.validateEngineCard(plat(['linux', 'linux'])).warnings.some(w => /twice/.test(w)))
  const perPlatform = file => plat(['linux', 'macos'], { launch: { file, argv: ['{params}'] } })
  check('platforms: a listed system without a launcher is refused', C.validateEngineCard(perPlatform({ linux: 'run.sh' })).errors.some(e => /no launcher for macos/.test(e)))
  check('platforms: a default launcher covers the listed systems', C.validateEngineCard(perPlatform({ default: 'run.sh' })).errors.length === 0)
  check('platforms: a plain launcher covers them too', C.validateEngineCard(perPlatform(['run.sh'])).errors.length === 0)
  check('platforms: a system not listed needs no launcher', C.validateEngineCard(plat(['linux'], { launch: { file: { linux: 'run.sh' }, argv: ['{params}'] } })).errors.length === 0)
  check('platforms: a launcher for a system not listed is a warning', C.validateEngineCard(plat(['linux'], { launch: { file: { linux: 'run.sh', windows: 'run.bat' }, argv: ['{params}'] } })).warnings.some(w => /launch.file.windows is never used/.test(w)))
  const rel = (assets, platforms = ['linux', 'windows']) => C.validateEngineCard({ ...plat(platforms), source: { repo: 'o/r' }, release: { assets } })
  check('platforms: no download for a listed system is a warning', rel({ linux: 'x' }).warnings.some(w => /nothing to download for windows/.test(w)))
  check('platforms: a default pattern covers the listed systems', rel({ default: 'x' }).warnings.length === 0)
  check('platforms: a download for a system not listed is a warning', rel({ linux: 'x', macos: 'y' }, ['linux']).warnings.some(w => /release.assets.macos is never used/.test(w)))
  check('platforms: samples are shown for a system the engine runs on', C.cardSamplePlatform(linuxOnly.card, 'darwin') === 'linux' && C.cardSamplePlatform(linuxOnly.card, 'linux') === 'linux')
  check('platforms: the first listed system is used in canonical order', C.cardSamplePlatform(C.validateEngineCard(plat(['macos', 'windows'])).card, 'linux') === 'win32')
  const winOnly = C.validateEngineCard(plat(['windows'], { launch: { file: 'run.bat', argv: ['--port', '{port}', '{params}'] } }))
  check('report: a Windows-only launcher is not questioned when the card says so', !R.cardWarnings(winOnly).some(w => /only exists on Windows/.test(w)))
  check('report: a Windows-only launcher is questioned when the card says nothing', R.cardWarnings(C.validateEngineCard({ ...base(), launch: { file: 'run.bat', argv: ['--port', '{port}', '{params}'] } })).some(w => /engine.platforms/.test(w)))
  const shOnly = C.validateEngineCard(plat(['linux', 'macos'], { launch: { file: 'run.sh', argv: ['--port', '{port}', '{params}'] } }))
  check('report: a shell launcher is not questioned when Windows is left out', !R.cardWarnings(shOnly).some(w => /cannot start on Windows/.test(w)))
}

// ----- loader -----
const builtinDir = path.join(tmp, 'builtin')
const customDir = path.join(tmp, 'custom')
const engines = path.join(tmp, 'engines')
fs.mkdirSync(builtinDir, { recursive: true })
fs.mkdirSync(path.join(engines, 'MyEngine', 'v1'), { recursive: true })
fs.mkdirSync(path.join(engines, 'MyEngine', 'v2'), { recursive: true })
const launcher = process.platform === 'win32' ? 'start.bat' : 'start.sh'
fs.writeFileSync(path.join(engines, 'MyEngine', 'v1', launcher), '')
fs.writeFileSync(path.join(engines, 'MyEngine', 'v2', launcher), '')
fs.mkdirSync(customDir, { recursive: true })
fs.writeFileSync(path.join(customDir, 'my-engine.json'), JSON.stringify(base()))
fs.writeFileSync(path.join(customDir, 'broken.json'), JSON.stringify({ cardVersion: 1, id: 'broken' }))
fs.writeFileSync(path.join(customDir, 'syntax.json'), '{ nope')
fs.writeFileSync(path.join(builtinDir, 'shipped.json'), JSON.stringify({ ...base(), id: 'shipped', label: 'Shipped', engine: { detect: { files: ['run'] }, folder: 'Shipped' } }))
fs.writeFileSync(path.join(customDir, 'shipped.json'), JSON.stringify({ ...base(), id: 'shipped', label: 'Mine', engine: { detect: { files: ['run'] }, folder: 'Shipped' } }))
fs.writeFileSync(path.join(customDir, 'my-fork.json'), JSON.stringify({ ...forkBase(), params: { categories: [{ name: 'Fork', commands: [{ arg: '--fork-flag', label: 'Fork flag', type: 'boolean' }, { arg: '--ctx-size', label: 'Context', type: 'number' }] }] } }))
fs.writeFileSync(path.join(customDir, 'bad-fork.json'), JSON.stringify({ ...forkBase(), id: 'bad-fork', launch: {} }))
L.initEngineCards(builtinDir, customDir, () => {}, () => ['--ctx-size', '--parallel'])
const list = L.listLoadedCards()
check('valid custom card loads', L.engineCardOf('my-engine')?.label === 'My Engine')
check('invalid card does not load', !L.engineCardOf('broken') && list.find(c => c.id === 'broken').errors.length > 0)
check('invalid JSON is reported', list.find(c => c.file.endsWith('syntax.json')).errors[0].startsWith('Not valid JSON'))
check('errors file is written beside the card', fs.existsSync(path.join(customDir, 'broken.errors.txt')))
check('a valid card has no errors file', !fs.existsSync(path.join(customDir, 'my-engine.errors.txt')))
{
  // A card that loads but has something to say gets the resolved launcher and sample command lines in its report.
  const lintCard = { ...base(), id: 'lint-card', label: 'Lint', engine: { detect: { files: ['run'] }, folder: 'Lint' }, launch: { file: 'run.bat', argv: ['--model', '{model}', '{params}'] } }
  fs.writeFileSync(path.join(customDir, 'lint-card.json'), JSON.stringify(lintCard))
  L.refreshEngineCards()
  const rep = fs.existsSync(path.join(customDir, 'lint-card.errors.txt')) ? fs.readFileSync(path.join(customDir, 'lint-card.errors.txt'), 'utf-8') : ''
  check('the report of a loadable card names lints, launchers and a sample command line', /never pass \{port\}/.test(rep) && /Launcher candidates/.test(rep) && /--model \/models\/example\.gguf/.test(rep), rep)
  fs.unlinkSync(path.join(customDir, 'lint-card.json'))
  L.refreshEngineCards()
}
check('a custom card replaces the built-in one', L.engineCardOf('shipped').label === 'Mine' && list.some(c => c.replaces))
fs.writeFileSync(path.join(customDir, 'broken.json'), JSON.stringify({ ...base(), id: 'broken', label: 'Fixed', engine: { detect: { files: ['run'] }, folder: 'Broken' } }))
L.refreshEngineCards()
check('fixing a card removes its errors file and loads it', !fs.existsSync(path.join(customDir, 'broken.errors.txt')) && L.engineCardOf('broken')?.label === 'Fixed')
check('folder lookup is case-insensitive', L.cardForFolder('myengine')?.card.id === 'my-engine')
const found = L.scanCardEngine(L.engineCardOf('my-engine'), 'My Engine', path.join(engines, 'MyEngine'), 'MyEngine', engines, 0, false)
check('each version folder with the launcher is one install, newest first', found.map(b => b.name).join() === 'v2,v1', found.map(b => b.name).join())
check('installs carry the card engine id', found.every(b => b.engine === 'my-engine' && b.exe === launcher))
fs.mkdirSync(path.join(engines, 'Flat'), { recursive: true })
fs.writeFileSync(path.join(engines, 'Flat', launcher), '')
const flat = L.scanCardEngine(L.engineCardOf('my-engine'), 'My Engine', path.join(engines, 'Flat'), 'Flat', engines, 0, false)
check('a launcher directly in the folder is one local install', flat.length === 1 && flat[0].name === 'local' && flat[0].path === path.join(engines, 'Flat'))
const spawnSpec = L.buildCardSpawn(path.join(engines, 'a', 'run.sh'), ['--x'], { K: 'v' })
check('.sh launchers run through bash', process.platform === 'win32' || (spawnSpec.command === 'bash' && spawnSpec.args[1] === '--x' && spawnSpec.options.env.K === 'v'))
check('a direct launcher runs as itself', L.buildCardSpawn('/x/engine', ['-a'], {}).command === '/x/engine')

const forkInfo = L.listLoadedCards().find(c => c.id === 'my-fork')
check('fork loader: it is listed as a fork and is not an engine', forkInfo?.kind === 'fork' && !L.engineCardOf('my-fork'))
check('fork loader: it is active for the tracker', L.activeForkCards().some(f => f.id === 'my-fork'))
check('fork loader: a copy of a built-in parameter is warned about', forkInfo.warnings.some(w => /--ctx-size/.test(w)) && !forkInfo.warnings.some(w => /--fork-flag/.test(w)), JSON.stringify(forkInfo.warnings))
check('fork loader: the warning is written beside the card', /Warnings:/.test(fs.readFileSync(path.join(customDir, 'my-fork.errors.txt'), 'utf8')))
check('fork loader: a refused fork card is not active', !L.activeForkCards().some(f => f.id === 'bad-fork') && L.listLoadedCards().find(c => c.id === 'bad-fork').errors.length > 0)
check('fork loader: a refused fork card gets an errors file', /Errors/.test(fs.readFileSync(path.join(customDir, 'bad-fork.errors.txt'), 'utf8')))

// ----- cards of the built-in engines (llama.cpp, Strata) -----
{
  const shipped = path.join(root, 'resources', 'engine-cards')
  const read = name => JSON.parse(fs.readFileSync(path.join(shipped, name), 'utf8'))
  const nativeBase = () => ({ cardVersion: 1, id: 'llama.cpp', label: 'llama.cpp', native: 'The app runs it.', engine: { detect: { files: ['run'] }, folder: 'llama.cpp' }, params: { categories: [{ name: 'Server', icon: 'Server', commands: [{ arg: '--port', label: 'Port', description: 'Port.', type: 'number' }] }] } })
  const nv = C.validateEngineCard(nativeBase(), { native: true })
  check('native: a card for a built-in engine is valid in native mode, without launch', !!nv.card && nv.errors.length === 0, nv.errors.join('; '))
  check('native: the note is kept on the card', nv.card.native === 'The app runs it.')
  check('native: a built-in id is refused in a custom card', C.validateEngineCard(nativeBase()).errors.some(e => /built-in engine/.test(e)))
  check('native: "native" in a custom card is only an unknown key', C.validateEngineCard({ ...base(), native: 'x' }).warnings.some(w => /native/.test(w)) && C.validateEngineCard({ ...base(), native: 'x' }).card.native === undefined)
  check('native: native mode needs the note', C.validateEngineCard({ ...nativeBase(), native: undefined }, { native: true }).errors.some(e => /native: required/.test(e)))
  check('native: native mode is only for built-in engines', C.validateEngineCard({ ...nativeBase(), id: 'my-engine' }, { native: true }).errors.some(e => /not a built-in engine/.test(e)))
  check('native: a launch block is still checked when there is one', C.validateEngineCard({ ...nativeBase(), launch: { file: '/abs', argv: [] } }, { native: true }).errors.some(e => /launch.file/.test(e)))
  check('native: other cards still need launch', C.validateEngineCard({ ...base(), launch: undefined }).errors.some(e => /launch: required/.test(e)))

  for (const [file, id, minParams] of [['llama.cpp.json', 'llama.cpp', 150], ['strata.json', 'strata', 30]]) {
    const v = C.validateEngineCard(read(file), { native: true })
    check(`shipped ${file}: valid with nothing to warn about`, !!v.card && v.errors.length === 0 && v.warnings.length === 0, v.errors.concat(v.warnings).join('; '))
    const cmds = (v.card?.params?.categories ?? []).flatMap(c => c.commands)
    check(`shipped ${file}: its id is the engine's`, v.card?.id === id && E.isBuiltinEngine(id))
    check(`shipped ${file}: a full parameter list`, cmds.length >= minParams, String(cmds.length))
    const args = cmds.map(c => c.arg)
    check(`shipped ${file}: every parameter is listed once`, new Set(args).size === args.length, args.filter((a, i) => args.indexOf(a) !== i).join(', '))
    check(`shipped ${file}: every parameter says what it is`, cmds.every(c => c.label && c.description && c.type))
  }
  check('shipped llama.cpp card: its launch is llama-server\'s', !!C.validateEngineCard(read('llama.cpp.json'), { native: true }).card.launch.argv.length)

  // The loader: native cards feed the parameter list and are not card engines.
  const nCustom = path.join(tmp, 'native-custom'); fs.mkdirSync(nCustom)
  fs.writeFileSync(path.join(nCustom, 'imposter.json'), JSON.stringify({ ...base(), id: 'llama.cpp' }))
  fs.writeFileSync(path.join(nCustom, 'imposter2.json'), JSON.stringify({ ...nativeBase(), id: 'strata' }))
  fs.writeFileSync(path.join(nCustom, 'fork.json'), JSON.stringify({ cardVersion: 1, id: 'nfork', label: 'N fork', extends: 'llama.cpp', source: { repo: 'o/r' }, params: { categories: [{ name: 'X', commands: [{ arg: '--ctx-size', label: 'c', description: 'd', type: 'number' }] }] } }))
  L.initEngineCards(shipped, nCustom, () => {}, () => (L.nativeCardOf('llama.cpp')?.params?.categories ?? []).flatMap(c => c.commands.flatMap(x => [x.arg, ...(x.aliases ?? [])])))
  const nl = L.listLoadedCards()
  check('native loader: both shipped cards are listed as built-in', ['llama.cpp', 'strata'].every(id => nl.some(c => c.id === id && c.source === 'built-in' && c.card?.native)))
  check('native loader: the parameter list is there for each', L.nativeCardOf('llama.cpp').params.categories.length > 5 && L.nativeCardOf('strata').params.categories.length > 5)
  check('native loader: they are not card engines', L.engineCardOf('llama.cpp') === null && L.engineCardOf('strata') === null)
  check('native loader: Ares, Basalt, Caldera and Radiance are the shipped engines that are card engines', L.activeEngineCards().map(c => c.id).join() === 'ares,basalt,caldera,radiance' && ['ares', 'basalt', 'caldera', 'radiance'].every(id => L.listLoadedCards().find(c => c.id === id).source === 'built-in' && L.nativeCardOf(id) === null))

  // The shipped Ares card (github.com/prometheion/ares).
  {
    const ares = L.engineCardOf('ares')
    const loaded = L.listLoadedCards().find(c => c.id === 'ares')
    check('ares: the shipped card loads with no errors and no warnings', loaded.errors.length === 0 && loaded.warnings.length === 0, JSON.stringify([...loaded.errors, ...loaded.warnings]))
    check('ares: it is a Linux-only card engine built from prometheion/ares', ares.engine.platforms.join() === 'linux' && ares.source.repo === 'prometheion/ares' && ares.source.branch === 'main' && !ares.native)
    check('ares: the Engine Tracker builds it with cargo and starts target/release/ares', JSON.stringify(ares.install.steps) === JSON.stringify([{ run: ['cargo', 'build', '--release'], platform: ['linux'] }]) && ares.launch.file === 'target/release/ares')
    check('ares: it builds with CUDA and ROCm, requiring CUDA 13', JSON.stringify(ares.engine.sdk) === JSON.stringify(['cuda', 'rocm']) && ares.engine.sdkMin.cuda === '13.0')
    check('ares: the app gives it the model, port, host and key, and nothing else', JSON.stringify(ares.launch.argv) === JSON.stringify(['--model', '{model}', '--port', '{port}', ['--host', '{host}'], ['--api-key', '{apiKey}'], '{params}']))
    check('ares: ready means /health answers (a single model is loaded before it listens)', ares.launch.ready.http === '/health')
    check('ares: it names the files that identify it in a folder and in the repository', cardDetect(ares))
    const all = ares.params.categories.flatMap(c => c.commands)
    const args = all.flatMap(c => [c.arg, ...(c.aliases ?? []), ...(c.short ? [c.short] : [])])
    check('ares: no parameter repeats the ones the app passes itself', !['--model', '--port', '--host', '--api-key'].some(a => args.includes(a)))
    check('ares: every parameter is unique and has a label and a description', new Set(all.map(c => c.arg)).size === all.length && all.every(c => c.label && c.description))
    check('ares: a Common view of a sensible size', (n => n >= 10 && n <= 20)(all.filter(c => c.common).length), String(all.filter(c => c.common).length))
    check('ares: the switch that defaults on can be turned off', all.find(c => c.arg === '--reasoning-preserve').offArg === '--no-reasoning-preserve')
    check('ares: it has FULL AUTO and the presets are valid', ares.params.presets.some(p => p.role === 'auto') && loaded.warnings.length === 0)
  }

  check('native loader: the built-in engines keep their own definitions', E.ENGINES['llama.cpp'].install === 'release' && E.ENGINES.strata.kind === 'model-specific')
  check('native loader: a custom card cannot take a built-in id', ['imposter.json', 'imposter2.json'].every(f => !L.listLoadedCards().find(c => c.file.endsWith(f)).card))
  check('native loader: fork cards are checked against the llama.cpp card', L.listLoadedCards().find(c => c.id === 'nfork').warnings.some(w => /--ctx-size/.test(w)))
  check('native loader: the shipped fork cards are built-in forks, with no warning about llama.cpp\'s own parameters',
    L.builtinForkCards().map(f => f.id).sort().join() === 'beellama,turboquant' && ['beellama', 'turboquant'].every(id => L.listLoadedCards().find(c => c.id === id).warnings.length === 0) && !L.builtinForkCards().some(f => f.id === 'nfork'))
  check('native loader: a card without a note is not native', L.nativeCardOf('my-engine') === null)
}

// ----- engine.detect: which files say a folder or repository is this engine -----
{
  const withDetect = d => ({ ...base(), engine: { folder: 'MyEngine', detect: d } })
  const ok = C.validateEngineCard(withDetect({ files: [['bin/server', 'bin/server.exe'], 'setup.py'], repo: ['setup.py', 'src/server.py'], roots: ['terminal'] }))
  check('detect: a card can say which files identify its engine', !!ok.card && ok.errors.length === 0 && ok.card.engine.detect.roots[0] === 'terminal')
  check('detect: a path outside the folder is refused', C.validateEngineCard(withDetect({ files: ['../x'] })).errors.some(e => /engine\.detect\.files/.test(e)))
  check('detect: an empty list is refused', C.validateEngineCard(withDetect({ files: [] })).errors.length > 0)
  check('detect: a * is fine in a folder but not in a repo', !!C.validateEngineCard(withDetect({ files: ['*.exe'] })).card && C.validateEngineCard(withDetect({ files: ['a'], repo: ['src/*.py'] })).errors.some(e => /\*/.test(e)))
  check('detect: an unknown key is warned about', C.validateEngineCard(withDetect({ files: ['a'], oops: 1 })).warnings.some(w => /oops/.test(w)))
  const noDetect = base(); delete noDetect.engine.detect
  check('detect: a card without it is refused', C.validateEngineCard(noDetect).errors.some(e => /engine\.detect: required/.test(e)))
  check('detect: the launcher files no longer stand in for it', C.validateEngineCard(noDetect).card === null)
  check('detect: the repository list falls back to the folder list', JSON.stringify(C.cardRepoDetect(C.validateEngineCard(withDetect({ files: ['a.py'] })).card)) === JSON.stringify({ files: ['a.py'], roots: [''] }))
  pending.push(C.detectionMet([['a', 'b'], 'c'], p => ['b', 'c'].includes(p)).then(v => check('detect: every entry must be found, any file of a list will do', v === true)))
  pending.push(C.detectionMet([['a', 'b'], 'c'], p => p === 'c').then(v => check('detect: a missing entry fails it', v === false)))
  for (const id of ['llama.cpp', 'strata']) {
    const card = JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards', id + '.json'), 'utf8'))
    const v = C.validateEngineCard(card, { native: true })
    check(`detect: the ${id} card carries its detection files`, !!v.card && !!v.card.engine.detect && C.cardRepoDetect(v.card).files.length > 0, JSON.stringify(v.errors))
  }
  const SL = bundle('src/main/strataLayout.ts', 'layout')
  const strataCard = JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards/strata.json'), 'utf8'))
  check('detect: the Strata card names the files the app itself looks for', JSON.stringify(strataCard.engine.detect.files) === JSON.stringify(SL.GIT_ENGINE_MARKERS))
  for (const f of fs.readdirSync(path.join(root, 'resources/engine-cards/examples'))) {
    const v = C.validateEngineCard(JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards/examples', f), 'utf8')))
    if (f === 'example-engine.json') check('detect: the example engine card carries its detection files', !!v.card?.engine.detect && v.errors.length === 0, JSON.stringify(v.errors))
  }
}

Promise.all(pending).then(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})
