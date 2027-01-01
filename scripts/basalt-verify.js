// Verifies the Basalt and Caldera cards, the .basalt model support and the reading of their
// /metrics: the cards load and are model-specific for .basalt files, their command lines and
// presets are right, the file reader reads a pack's header and meta section, the parts of a
// pack are one model, and the four counters of the Performance view come out right.
//
//   node scripts/basalt-verify.js [path/to/basalt-clone [path/to/caldera-clone]]
//
// With clones given, every flag of the cards is also looked up in the engine's own sources.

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'basalt-verify-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const C = bundle('src/shared/engineCard.ts', 'card')
const K = bundle('src/shared/cardContext.ts', 'ctx')
const R = bundle('src/shared/cardRules.ts', 'rules')
const E = bundle('src/shared/engines.ts', 'engines')
const B = bundle('src/shared/basaltPack.ts', 'pack')
const M = bundle('src/shared/basaltMetrics.ts', 'metrics')
const H = bundle('src/shared/hubFiles.ts', 'hub')
const G = bundle('src/shared/ggufShards.ts', 'shards')

const cardPath = id => path.join(root, 'resources/engine-cards', id + '.json')
const cards = {}
for (const id of ['basalt', 'caldera']) {
  const raw = JSON.parse(fs.readFileSync(cardPath(id), 'utf8'))
  const v = C.validateEngineCard(raw)
  check(`${id}: the card is valid, with no warnings`, v.errors.length === 0 && v.warnings.length === 0, JSON.stringify([...v.errors, ...v.warnings]))
  cards[id] = v.card
}

const baseCtx = over => {
  const c = K.emptyCardContext('linux')
  return { ...c, model: { path: '/m/a.basalt', fileName: 'a.basalt', sizeMB: 20000, arch: 'qwen4exp', contextLength: 262144, layers: 40, expertCount: 256, expertUsedCount: 8, hiddenSize: 2048, headCount: 16, kvHeads: 2, isMoe: true, ...(over || {}) } }
}

for (const id of ['basalt', 'caldera']) {
  const card = cards[id]
  const label = card.label

  // ----- identity, launch, install -----
  check(`${id}: the card names .basalt as the files it runs`, JSON.stringify(card.engine.modelExtensions) === JSON.stringify(['.basalt']))
  const def = C.cardToEngineDef(card)
  check(`${id}: the engine definition is model-specific with its extensions`, def.kind === 'model-specific' && def.modelExtensions.join() === '.basalt')
  E.registerCardEngines([def])
  check(`${id}: automatic disk checkpoints use a per-model directory and budget`, (() => {
    const args = R.automaticCheckpointArgs(card, {}, { checkpointDir: '/checkpoints', checkpointName: 'model-template' })
    return card.checkpoints.enable.directory === true && args['--conversation-cache-dir'] === '/checkpoints/model-template.conversations' && args['--conversation-cache-disk-mib'] === 4096
  })())
  check(`${id}: directory checkpoints require automatic mode`, (() => {
    const raw = JSON.parse(fs.readFileSync(cardPath(id), 'utf8'))
    const result = C.validateEngineCard({ ...raw, checkpoints: { ...card.checkpoints, automatic: false } })
    return result.errors.some(e => e.includes('requires "automatic"'))
  })())
  check(`${id}: checkpoint saving uses the shared override block`, card.params.blocks.some(b => b.kind === 'override' && b.key === '__checkpointMode'))
  check(`${id}: it accepts a .basalt file, also a part 1, and no GGUF`,
    E.engineAcceptsModel(id, null, '/m/Qwen4-35B-A3B.basalt') && E.engineAcceptsModel(id, null, 'C:\\m\\Pack-01.BASALT') && !E.engineAcceptsModel(id, null, '/m/a.gguf') && !E.engineAcceptsModel(id, null))
  check(`${id}: a generic engine still takes any model`, E.engineAcceptsModel('llama.cpp', null, '/m/a.gguf') && E.engineAcceptsModel('llama.cpp', null, '/m/a.basalt'))
  check(`${id}: it is a built-in card of platforms Linux and Windows`, card.engine.platforms.join() === 'windows,linux' || card.engine.platforms.join() === 'linux,windows')
  check(`${id}: the launcher is bin/basalt (bin/basalt.exe on Windows)`, card.launch.file.default === 'bin/basalt' && card.launch.file.windows === 'bin/basalt.exe')
  check(`${id}: the server answers /health 503 while it loads, so ready means the model is loaded`,
    card.launch.ready.http === '/health' && JSON.stringify(card.launch.argv).includes('"--health-loading","503"'))
  check(`${id}: the app gives it the model, port, host, key and alias`, JSON.stringify(card.launch.argv) === JSON.stringify(['serve', '--model', '{model}', '--port', '{port}', ['--host', '{host}'], ['--api-key', '{apiKey}'], '--alias', '{name}', '--health-loading', '503', '{params}']))
  check(`${id}: metrics come from the Prometheus text, read as basalt`, card.launch.metrics.format === 'basalt' && card.launch.metrics.path === '/metrics?format=prometheus')
  check(`${id}: it has no release download (the build makes the Python environment the server needs)`, !card.release)
  check(`${id}: Engine Tracker source and a build step per system`, card.source.branch === 'main' && card.install.steps.length > 0)

  // ----- command lines -----
  const input = (args, over) => { const context = baseCtx(over); return { modelPath: '/m/a.basalt', port: 8080, engineDir: '/e', args, context: { ...context, template: { ...context.template, name: 'Qwen4' } } } }
  const run = (args, over) => { const r = C.buildCardArgv(card, input(args, over)); return r.error ? r.error : r.argv.join(' ') }
  check(`${id}: the plain command line`, run({}) === 'serve --model /m/a.basalt --port 8080 --alias Qwen4 --health-loading 503', run({}))
  check(`${id}: a host and a key are passed when given`, (() => { const r = C.buildCardArgv(card, { ...input({}), host: '0.0.0.0', apiKey: 'k' }); return r.argv.join(' ') === 'serve --model /m/a.basalt --port 8080 --host 0.0.0.0 --api-key k --alias Qwen4 --health-loading 503' })())
  check(`${id}: Custom Arguments cannot override what the app sets`, run({ __customArgs: '--port 9 --alias x --top-k 5' }).includes('--top-k 5') === true && !/--port 9|--alias x/.test(run({ __customArgs: '--port 9 --alias x --top-k 5' })), run({ __customArgs: '--port 9 --alias x --top-k 5' }))
  const withArgs = run({ '--max-context': 32768, '--kv': 'int8', '--temperature': 0.7, '--grammar': false })
  check(`${id}: numbers, selects and an off switch are sent as flags`, withArgs.endsWith('--max-context 32768 --kv int8 --temperature 0.7 --no-grammar') || withArgs.includes('--max-context 32768') && withArgs.includes('--kv int8') && withArgs.includes('--temperature 0.7') && withArgs.includes('--no-grammar'), withArgs)

  // ----- hiding what the model does not take -----
  const hidden = (arch, args) => run(args, { arch })
  check(`${id}: a qwen4exp-only flag is sent for qwen4exp and left out for another architecture`,
    hidden('qwen4exp', { '--mtp-window': 4096 }).includes('--mtp-window 4096') && !hidden('qwen35', { '--mtp-window': 4096 }).includes('--mtp-window'))
  check(`${id}: a flag for several models is sent for them and left out for the rest`,
    hidden('deepseek41', { '--draft-experts': 16 }).includes('--draft-experts 16') && hidden('ernie55', { '--draft-experts': 16 }).includes('--draft-experts 16') && !hidden('qwen4exp', { '--draft-experts': 16 }).includes('--draft-experts'))
  check(`${id}: the architectures with names that differ from their model ids are known (hy_v4_flash, glm5-next)`,
    !hidden('hy_v4_flash', { '--route-tail-skip': 3 }).includes('undefined') && hidden('hy_v4_flash', { '--route-tail-skip': 3 }).includes('--route-tail-skip 3') && !hidden('glm5-next', { '--route-tail-skip': 3 }).includes('--route-tail-skip') && hidden('glm5-next', { '--spec': 4 }).includes('--spec 4'))
  check(`${id}: a model of one slot is not sent --max-running`, hidden('qwen4exp', { '--max-running': 4 }).includes('--max-running 4') && !hidden('glm5-next', { '--max-running': 4 }).includes('--max-running') && !hidden('ernie55', { '--max-running': 4 }).includes('--max-running'))
  check(`${id}: an architecture the engine does not run is warned about, a known one is not`, JSON.stringify(R.resolveCard(card, {}, baseCtx({ arch: 'llama' })).banners ?? R.resolveCard(card, {}, baseCtx({ arch: 'llama' }))).includes('llama') && !JSON.stringify(R.resolveCard(card, {}, baseCtx({ arch: 'glm5-next' })).banners ?? '').includes('refused'))

  // ----- presets -----
  const presets = card.params.presets
  check(`${id}: the presets are FULL AUTO and Quick`, presets.map(p => p.role).join() === 'auto,quick')
  const quick = (over, args, defaultContext) => { const c = baseCtx(over); if (defaultContext !== undefined) c.overrides = { ...c.overrides, defaultContext }; return R.applyPreset(card, presets.find(p => p.id === 'quick'), args || {}, c) }
  let a = quick({})
  check(`${id}: Quick gives 32768 of context and the nvfp4 KV cache to Qwen4-35B-A3B`, a['--max-context'] === 32768 && a['--kv'] === 'nvfp4', JSON.stringify(a))
  a = quick({ arch: 'qwen35' })
  check(`${id}: Quick gives the int8 KV cache to a Qwen3.5 model`, a['--max-context'] === 32768 && a['--kv'] === 'int8', JSON.stringify(a))
  check(`${id}: Quick gives fp8 to a model without int8`, quick({ arch: 'deepseek41' })['--kv'] === 'fp8' && quick({ arch: 'gemma4' })['--kv'] === 'fp8')
  check(`${id}: Quick gives nvfp4 to Qwen4-35B-A3B and int8 to Flash-Next`, quick({ arch: 'qwen4exp', layers: 40, expertCount: 256 })['--kv'] === 'nvfp4' && quick({ arch: 'qwen4exp', layers: 48, expertCount: 512 })['--kv'] === 'int8')
  check(`${id}: Quick leaves GLM, which has one format, alone`, quick({ arch: 'glm5next' })['--kv'] === undefined)
  check(`${id}: Quick caps the context at the model's own where that is shorter`, quick({ contextLength: 8192 })['--max-context'] === 8192)
  check(`${id}: Quick keeps a context the user chose and leaves it out when the default context is 0`, quick({}, { '--max-context': 65536 })['--max-context'] === 65536 && quick({}, {}, 0)['--max-context'] === undefined)
  a = R.applyPreset(card, presets.find(p => p.id === 'auto'), { '--max-context': 65536, '--gpu': '0', '--temperature': 0.7, '--debug': true }, baseCtx())
  check(`${id}: FULL AUTO clears placement and context and keeps sampling, server and logging rows`, a['--max-context'] === undefined && a['--gpu'] === undefined && a['--temperature'] === 0.7 && a['--debug'] === true, JSON.stringify(a))

  // ----- the editor -----
  const all = card.params.categories.flatMap(c => c.commands)
  const map = R.cardParamMap(card)
  const bound = new Set(card.params.blocks.flatMap(b => [b.arg, ...Object.values(b.map || {}), ...(b.methods || []).flatMap(m => Object.keys(m.args || {}))].filter(Boolean)))
  check(`${id}: arguments are unique`, new Set(all.map(c => c.arg)).size === all.length)
  check(`${id}: the card uses only the widgets the llama.cpp and Strata cards use`, all.every(c => !c.widget || ['slider', 'keyvalue', 'list'].includes(c.widget)), all.filter(c => c.widget && !['slider', 'keyvalue', 'list'].includes(c.widget)).map(c => c.arg).join())
  const small = w => ['to', 'of', 'and', 'for', 'in', 'on', 'the', 'a'].includes(w)
  check(`${id}: every label is Title Case like the other cards`, all.filter(c => !c.internal).every(c => c.label.split(' ').every(w => !/^[a-z]/.test(w) || small(w))), all.filter(c => !c.internal && !c.label.split(' ').every(w => !/^[a-z]/.test(w) || small(w))).map(c => c.label).join('; '))
  check(`${id}: a path is a text box with a path placeholder`, ['--expert-profile', '--draft-vocab', '--conversation-cache-dir', '--trace-dir', '--draft-log'].every(x => !map.has(x) || /^\/path\/to\//.test(map.get(x).placeholder || '')))
  check(`${id}: the sampling rows have sliders`, ['--temperature', '--top-k', '--top-p', '--min-p'].every(x => map.get(x).widget === 'slider'))
  check(`${id}: the context size, the drafter, sampling, reasoning and checkpoint are drawn by blocks`, ['--max-context', '--temperature', '--top-p', '--reasoning-budget-tokens'].every(x => bound.has(x)) && card.params.blocks.map(b => b.kind).join() === 'override,context,speculation,sampling,reasoning')
  check(`${id}: every flag the app sets itself is left out of the list`, ['--model', '--port', '--host', '--api-key', '--alias', '--health-loading', '--config'].every(x => !map.has(x)))
  check(`${id}: the context slider ends at the model's context`, /model\.contextLength/.test(map.get('--max-context').exprs.max))
  check(`${id}: the Parallel Inference override goes to --max-running`, card.overrides.global.parallel === '--max-running' && map.has('--max-running'))
  check(`${id}: no non-ASCII character in the card`, !/[^\x00-\x7f]/.test(fs.readFileSync(cardPath(id), 'utf8')))
}

// ----- what differs between the two -----
{
  const b = R.cardParamMap(cards.basalt), c = R.cardParamMap(cards.caldera)
  check('caldera: lacks the queue flags its server does not have, basalt has them', ['--max-queue', '--queue-timeout'].every(x => b.has(x) && !c.has(x)))
  check('caldera: --kv-pool is an on/off switch (its server has --no-kv-pool), basalt\'s takes on, full or a count',
    c.get('--kv-pool').type === 'boolean' && c.get('--kv-pool').offArg === '--no-kv-pool' && b.get('--kv-pool').type === 'string')
  const cb = JSON.stringify(cards.basalt.engine.detect), cc = JSON.stringify(cards.caldera.engine.detect)
  check('the two cards tell their folders apart (Caldera is a fork of Basalt)', cb !== cc && cb.includes('data/flags.toml') && cc.includes('scripts/install.sh') && !cc.includes('data/flags.toml'))
  const linuxInstall = cards.caldera.install.steps.find(st => (st.platform || []).includes('linux') && st.run.includes('scripts/install.sh'))
  check('caldera on Linux names a CMake preset, since its script otherwise forces the hipcc wrapper as the compiler (CMake 4 refuses it)', !!linuxInstall && linuxInstall.run.join(' ') === 'bash scripts/install.sh --skip-doctor --preset hip-release')
  check('the build of Caldera makes the Python environment its server runs in', cards.caldera.install.steps.filter(s => s.run.includes('venv')).length === 2 && cards.caldera.install.steps.filter(s => s.run.join(' ').includes('requirements.txt')).length === 2)
}

// ----- the SDK a card is built and run with -----
{
  check('basalt is built and run with the CUDA toolkit, caldera with the ROCm SDK', cards.basalt.engine.sdk === 'cuda' && cards.caldera.engine.sdk === 'rocm')
  const multi = C.validateEngineCard({ ...JSON.parse(fs.readFileSync(cardPath('basalt'), 'utf8')), engine: { ...cards.basalt.engine, sdk: ['cuda', 'rocm'], sdkMin: { cuda: '13.0' } } })
  check('a card can declare both SDKs and per-SDK minimums', multi.errors.length === 0 && JSON.stringify(multi.card.engine.sdk) === JSON.stringify(['cuda', 'rocm']) && multi.card.engine.sdkMin.cuda === '13.0', multi.errors.join('; '))
  const duplicate = C.validateEngineCard({ ...JSON.parse(fs.readFileSync(cardPath('basalt'), 'utf8')), engine: { ...cards.basalt.engine, sdk: ['cuda', 'cuda'] } })
  check('duplicate SDK entries are refused', duplicate.errors.some(e => /engine\.sdk/.test(e)))
  const ambiguous = C.validateEngineCard({ ...JSON.parse(fs.readFileSync(cardPath('basalt'), 'utf8')), engine: { ...cards.basalt.engine, sdk: ['cuda', 'rocm'], sdkMin: '13.0' } })
  check('a single minimum is refused when several SDKs are listed', ambiguous.errors.some(e => /engine\.sdkMin/.test(e)))
  const bad = C.validateEngineCard({ ...JSON.parse(fs.readFileSync(cardPath('basalt'), 'utf8')), engine: { ...cards.basalt.engine, sdk: 'vulkan' } })
  check('a card naming another SDK is refused', bad.errors.some(e => /engine\.sdk/.test(e)))
  const none = C.validateEngineCard({ ...JSON.parse(fs.readFileSync(cardPath('basalt'), 'utf8')), engine: { ...JSON.parse(fs.readFileSync(cardPath('basalt'), 'utf8')).engine, sdk: undefined, sdkMin: undefined } })
  check('a card without an SDK is as valid as before', none.errors.length === 0 && none.card.engine.sdk === undefined)

  const S = bundle('src/main/cardSdk.ts', 'cardsdk')
  const merged = S.mergeCardSdks([
    { kind: 'cuda', label: 'CUDA', root: '/cuda', buildEnv: { CUDA_PATH: '/cuda' }, runtimeEnv: { CUDA_PATH: '/cuda', LD_LIBRARY_PATH: '/cuda/lib64' }, buildPathDirs: ['/cuda/bin'], runtimePathDirs: ['/cuda/lib64'] },
    { kind: 'rocm', label: 'ROCm', root: '/rocm', buildEnv: { ROCM_PATH: '/rocm', HIP_PATH: '/rocm' }, runtimeEnv: { ROCM_PATH: '/rocm', HIP_PATH: '/rocm', LD_LIBRARY_PATH: '/rocm/lib' }, buildPathDirs: ['/rocm/bin'], runtimePathDirs: ['/rocm/lib'] }
  ], 'linux')
  const buildPathValue = merged.buildEnv.PATH || merged.buildEnv.Path || ''
  const runtimePathValue = merged.runtimeEnv.LD_LIBRARY_PATH || ''
  check('multiple SDKs keep both compiler and library paths', merged.buildEnv.CUDA_PATH === '/cuda' && merged.buildEnv.ROCM_PATH === '/rocm' && buildPathValue.split(path.delimiter).includes('/cuda/bin') && buildPathValue.split(path.delimiter).includes('/rocm/bin') && runtimePathValue.split(path.delimiter).includes('/cuda/lib64') && runtimePathValue.split(path.delimiter).includes('/rocm/lib'))
  const fake = path.join(tmp, 'sdk')
  const mk = (...p) => { fs.mkdirSync(path.dirname(path.join(fake, ...p)), { recursive: true }); fs.writeFileSync(path.join(fake, ...p), '#!/bin/sh\n', { mode: 0o755 }) }
  const saved = { ...process.env }
  const reset = () => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) }
  try {
    // CUDA: found through CUDA_PATH, the way a machine with the toolkit has it.
    for (const k of ['CUDA_PATH', 'CUDA_HOME']) delete process.env[k]
    const cuda = path.join(fake, 'cuda')
    fs.mkdirSync(path.join(cuda, 'bin'), { recursive: true }); fs.mkdirSync(path.join(cuda, 'lib64'), { recursive: true })
    fs.writeFileSync(path.join(cuda, 'bin', 'nvcc'), '#!/bin/sh\n', { mode: 0o755 })
    fs.writeFileSync(path.join(cuda, 'version.json'), JSON.stringify({ cuda: { version: '13.0.1' } }))
    process.env.CUDA_PATH = cuda
    const c = S.cardSdk('cuda', path.join(tmp, 'engines'), 'linux')
    check('cuda: the toolkit is found and nvcc is put in front of the PATH of the install steps', c.root === cuda && c.buildEnv.CUDA_PATH === cuda && c.buildEnv.CUDA_HOME === cuda && c.buildEnv.PATH.split(path.delimiter)[0] === path.join(cuda, 'bin'), JSON.stringify(c))
    check('cuda: the engine gets the toolkit libraries when it runs', c.runtimeEnv.LD_LIBRARY_PATH.split(path.delimiter)[0] === path.join(cuda, 'lib64') && S.cardSdkNote(c).startsWith('Using the CUDA toolkit'))
    delete process.env.CUDA_PATH
    process.env.PATH = '/nonexistent'
    const none2 = S.cardSdk('cuda', path.join(tmp, 'engines'), 'linux')
    check('cuda: with no toolkit there is nothing to add, and the log says so', (none2.root === null || fs.existsSync('/usr/local/cuda')) && (none2.root !== null || (Object.keys(none2.buildEnv).length === 0 && /Warning: no CUDA toolkit that fits was found/.test(S.cardSdkNote(none2)))), JSON.stringify(none2))
    // ROCm: a system install that is not on the PATH (HIP_PATH points at it).
    const rocm = path.join(fake, 'rocm')
    fs.mkdirSync(path.join(rocm, 'lib', 'cmake', 'hip'), { recursive: true }); fs.mkdirSync(path.join(rocm, 'lib', 'llvm', 'bin'), { recursive: true }); fs.mkdirSync(path.join(rocm, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(rocm, 'lib', 'cmake', 'hip', 'hip-config.cmake'), '')
    fs.writeFileSync(path.join(rocm, 'lib', 'llvm', 'bin', 'clang'), '#!/bin/sh\n', { mode: 0o755 })
    fs.writeFileSync(path.join(rocm, 'bin', 'hipcc'), '#!/bin/sh\n', { mode: 0o755 })
    process.env.PATH = '/usr/bin'
    process.env.HIP_PATH = rocm
    const r = S.cardSdk('rocm', path.join(tmp, 'engines'), 'linux')
    check('rocm: a system SDK that is not on the PATH is found, and hipcc is put on the PATH of the install steps', r.root === rocm && r.buildEnv.ROCM_PATH === rocm && r.buildEnv.HIP_PATH === rocm && r.buildEnv.PATH.split(path.delimiter).includes(path.join(rocm, 'bin')) && r.buildEnv.PATH.split(path.delimiter)[0] === path.join(rocm, 'bin'), JSON.stringify(r))
    check('rocm: the engine gets HIP_PATH and the libraries when it runs', r.runtimeEnv.ROCM_PATH === rocm && r.runtimeEnv.HIP_PATH === rocm && typeof r.runtimeEnv.LD_LIBRARY_PATH === 'string' && /^Using the ROCm SDK/.test(S.cardSdkNote(r)))
    for (const k of ['HIP_PATH', 'ROCM_PATH']) delete process.env[k]
    const none3 = S.cardSdk('rocm', path.join(tmp, 'engines'), 'linux')
    check('rocm: with no SDK anywhere the log says so, and nothing is added', none3.root !== null || (Object.keys(none3.buildEnv).length === 0 && /Warning: no ROCm SDK was found/.test(S.cardSdkNote(none3))))
    reset()
  } finally { reset() }
}

// ----- the shipped cards load as built-in engines -----
{
  const L = bundle('src/main/engineCards.ts', 'loader')
  const dir = fs.mkdtempSync(path.join(tmp, 'custom-'))
  L.initEngineCards(path.join(root, 'resources/engine-cards'), dir, () => {}, () => [])
  const info = id => L.listLoadedCards().find(c => c.id === id)
  for (const id of ['basalt', 'caldera']) check(`${id}: the loader lists it as built-in, with no errors and no warnings`, info(id) && info(id).source === 'built-in' && info(id).errors.length === 0 && info(id).warnings.length === 0, JSON.stringify(info(id)))
  check('basalt and caldera are card engines, beside ares and radiance', L.activeEngineCards().map(c => c.id).join() === 'ares,basalt,caldera,radiance')
}

// ----- the .basalt file -----
const MAGIC = 'BASALTMF'
function pack({ version = 3, part = 0, extra = 0, sections }) {
  const head = Buffer.alloc(64 * 1024)
  head.write(MAGIC, 0, 'latin1')
  head.writeUInt32LE(version, 8)
  head.writeUInt32LE(sections.length, 12)
  head[24] = part
  head[25] = extra
  let off = head.length
  const bodies = []
  sections.forEach((s, i) => {
    const o = 64 + i * 128
    head.write(s.name, o, 'latin1')
    head.writeBigUInt64LE(BigInt(off), o + 64)
    head.writeBigUInt64LE(BigInt(s.body.length), o + 72)
    head[o + 64 + 8 + 8 + 32] = s.part || 0
    bodies.push(s.body)
    off += s.body.length
  })
  head.writeBigUInt64LE(BigInt(off), 16)
  return Buffer.concat([head, ...bodies])
}
const kv = { 'general.architecture': 'qwen4exp', 'general.name': 'Qwen4 35B A3B', 'qwen4exp.context_length': 262144, 'qwen4exp.block_count': 40, 'qwen4exp.expert_count': 256, 'qwen4exp.expert_used_count': 8, 'qwen4exp.embedding_length': 2048, 'qwen4exp.attention.head_count': 16, 'qwen4exp.attention.head_count_kv': 2, 'tokenizer.ggml.tokens': ['a', 'b', 'c'] }
const meta = Buffer.from(JSON.stringify({ format: 'basalt', version: 3, name: 'fallback', gguf_kv: kv }))
const file = pack({ sections: [{ name: 'meta', body: meta }, { name: 'mtp/blk.0', body: Buffer.alloc(16) }, { name: 'weights/0', body: Buffer.alloc(64) }] })
{
  const h = B.parseBasaltHeader(file.subarray(0, B.BASALT_HEADER_BYTES))
  check('the header: version, size, part and section table', h.version === 3 && h.fileBytes === file.length && h.part === 0 && h.extraParts === 0 && h.sections.map(s => s.name).join() === 'meta,mtp/blk.0,weights/0', JSON.stringify(h))
  const m = JSON.parse(file.subarray(h.sections[0].offset, h.sections[0].offset + h.sections[0].bytes).toString())
  const f = B.basaltFacts(m, h.sections.map(s => s.name))
  check('the facts come from the meta section like a GGUF reader gives them', f.architecture === 'qwen4exp' && f.modelName === 'Qwen4 35B A3B' && f.contextLength === 262144 && f.blockCount === 40 && f.expertCount === 256 && f.expertUsedCount === 8 && f.hiddenSize === 2048 && f.headCount === 16 && f.kvHeads === 2 && f.vocabSize === 3 && f.hasNativeMtp === true, JSON.stringify(f))
  check('a pack with no mtp section has no native MTP, and a name falls back to the meta name', (() => { const x = B.basaltFacts({ name: 'n', gguf_kv: { 'general.architecture': 'gemma4' } }, ['meta']); return x.hasNativeMtp === false && x.modelName === 'n' && x.contextLength === null })())
  for (const [what, bytes] of [['a wrong magic', Buffer.concat([Buffer.from('NOTBASAL'), file.subarray(8, 4096)])], ['a version the reader does not know', (() => { const x = Buffer.from(file.subarray(0, 4096)); x.writeUInt32LE(9, 8); return x })()], ['a file cut short', file.subarray(0, 20)]]) {
    let msg = ''
    try { B.parseBasaltHeader(bytes) } catch (e) { msg = e.message }
    check(`the header: ${what} is refused with a reason`, msg.length > 0, msg)
  }
  // The same reading from disk, as the app does it.
  const P = bundle('src/main/basaltPack.ts', 'packio')
  const dir = fs.mkdtempSync(path.join(tmp, 'models-'))
  fs.writeFileSync(path.join(dir, 'Qwen4-35B.basalt'), file)
  fs.writeFileSync(path.join(dir, 'cut.basalt'), file.subarray(0, B.BASALT_HEADER_BYTES + 3))
  fs.writeFileSync(path.join(dir, 'junk.basalt'), Buffer.from('not a pack'))
  ;(async () => {
    const r = await P.readBasaltPack(path.join(dir, 'Qwen4-35B.basalt'))
    check('readBasaltPack reads the meta section from disk', r.problem === null && r.meta.gguf_kv['general.architecture'] === 'qwen4exp' && r.header.sections.length === 3, JSON.stringify(r.problem))
    const cut = await P.readBasaltPack(path.join(dir, 'cut.basalt'))
    check('a pack still downloading (meta cut short) is reported, not read', cut.meta === null && /cut short|still downloading/.test(cut.problem), cut.problem)
    const junk = await P.readBasaltPack(path.join(dir, 'junk.basalt'))
    check('a file that is not a pack is reported', junk.meta === null && !!junk.problem, junk.problem)
    const missing = await P.readBasaltPack(path.join(dir, 'nope.basalt'))
    check('a missing file is reported', missing.meta === null && !!missing.problem)
    const part1 = pack({ extra: 2, sections: [{ name: 'meta', body: meta }] })
    fs.writeFileSync(path.join(dir, 'Big-01.basalt'), part1)
    check('a part 1 says how many files its pack has', (await P.basaltPackFileCount(path.join(dir, 'Big-01.basalt'))) === 3 && (await P.basaltPackFileCount(path.join(dir, 'Qwen4-35B.basalt'))) === 1 && (await P.basaltPackFileCount(path.join(dir, 'nope.basalt'))) === undefined)
    const later = pack({ part: 1, sections: [{ name: 'weights/9', body: Buffer.alloc(8) }] })
    fs.writeFileSync(path.join(dir, 'Big-02.basalt'), later)
    const l = await P.readBasaltPack(path.join(dir, 'Big-02.basalt'))
    check('a later part is not a model of its own', l.meta === null && /later part/.test(l.problem), l.problem)
    finish()
  })().catch(e => { console.log('FAIL  async checks threw: ' + e.stack); failed++; finish() })
}

// ----- parts -----
{
  const e = (name, size) => ({ name, path: '/m/' + name, size })
  check('part names: NAME-01.basalt is part 1 of NAME', (() => { const p = B.parseBasaltPartName('Big-Pack-01.basalt'); return p.prefix === 'Big-Pack' && p.index === 1 && p.ext === '.basalt' && B.basaltPartName(p, 2) === 'Big-Pack-02.basalt' })())
  check('part names: a GGUF shard and a plain name are not parts', B.parseBasaltPartName('m-00001-of-00004.gguf') === null && B.parseBasaltPartName('Plain.basalt') === null)
  const files = [e('Big-01.basalt', 100), e('Big-02.basalt', 50), e('Big-03.basalt', 25), e('Solo.basalt', 10), e('a.gguf', 5), e('Lone-02.basalt', 7), e('One-01.basalt', 3)]
  const g = B.groupBasaltParts(files, f => (f.name === 'Big-01.basalt' ? 3 : undefined))
  const names = g.map(x => x.name)
  check('grouping: the parts of a pack are one model named after the set, at part 1, with their sizes added up', (() => { const big = g.find(x => x.name === 'Big.basalt'); return big && big.path === '/m/Big-01.basalt' && big.size === 175 && big.shards.present === 3 && big.shards.total === 3 && big.shards.files.length === 3 })(), JSON.stringify(g))
  check('grouping: later parts are not listed, other files stay as they are', !names.includes('Big-02.basalt') && !names.includes('Big-03.basalt') && names.includes('Solo.basalt') && names.includes('a.gguf'))
  check('grouping: a part 2 with no part 1 is an ordinary file, a lone -01 whose header says one file is too', names.includes('Lone-02.basalt') && names.includes('One-01.basalt'))
  const partial = B.groupBasaltParts([e('Big-01.basalt', 100), e('Big-03.basalt', 25)], () => 3)
  check('grouping: a pack with a part missing says so', partial.length === 1 && partial[0].shards.present === 2 && partial[0].shards.total === 3, JSON.stringify(partial))
  const sharded = B.groupBasaltParts([e('Big-01.basalt', 100), e('Big-02.basalt', 50)], () => undefined)
  check('grouping: without a header the parts found are the count', sharded.length === 1 && sharded[0].shards.total === 2)
  check('the Template name of a pack is the name of the set', G.modelNameOfPath('/m/Big-01.basalt') === 'Big' && G.modelNameOfPath('C:\\m\\Qwen4.basalt') === 'Qwen4' && G.modelNameOfPath('/m/a-01.gguf') === 'a-01' && G.modelNameOfPath('/m/b-00001-of-00002.gguf') === 'b')
  const hub = H.groupHubFiles([{ name: 'P-01.basalt', size: 10, downloadUrl: 'u1' }, { name: 'P-02.basalt', size: 5, downloadUrl: 'u2' }, { name: 'Q.basalt', size: 3, downloadUrl: 'u3' }, { name: 'R-02.basalt', size: 1, downloadUrl: 'u4' }], 'repo')
  const ent = t => hub.find(x => x.title === t)
  check('the Hub lists the parts of a pack as one download, in order, complete when none is missing', ent('P.basalt') && ent('P.basalt').shards.map(s => s.downloadUrl).join() === 'u1,u2' && ent('P.basalt').complete && ent('P.basalt').shardCount === 2 && ent('P.basalt').size === 15, JSON.stringify(hub))
  check('the Hub lists a single pack as itself and flags a set without its first part', ent('Q.basalt') && ent('Q.basalt').complete && ent('R.basalt') && !ent('R.basalt').complete)
}

// ----- metrics -----
{
  const live = { basalt_prompt_tokens_total: 1000, basalt_prefix_cache_hit_tokens_total: 600, basalt_prompt_seconds_total: 2, basalt_generation_tokens_total: 300, basalt_decode_seconds_total: 6 }
  const out = M.basaltToLlamaMetrics(live)
  check('metrics: the prompt tokens are those read, not those taken from the prefix cache', out['llamacpp:prompt_tokens_total'] === 400 && out['llamacpp:prompt_seconds_total'] === 2, JSON.stringify(out))
  check('metrics: the generation counters pass through', out['llamacpp:tokens_predicted_total'] === 300 && out['llamacpp:tokens_predicted_seconds_total'] === 6)
  check('metrics: no cache counter means every prompt token was read; no counters means no output', M.basaltToLlamaMetrics({ basalt_prompt_tokens_total: 50 })['llamacpp:prompt_tokens_total'] === 50 && Object.keys(M.basaltToLlamaMetrics({ basalt_up: 1 })).length === 0)
  check('metrics: a cache hit count above the prompt count cannot make a negative', M.basaltToLlamaMetrics({ basalt_prompt_tokens_total: 5, basalt_prefix_cache_hit_tokens_total: 9 })['llamacpp:prompt_tokens_total'] === 0)
  const P2 = (() => { const stub = path.join(tmp, 'electron-stub.js'); fs.writeFileSync(stub, 'module.exports = { BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null }, ipcMain: { handle() {} }, dialog: {} }\n'); const o = path.join(tmp, 'perf.js'); esbuild.buildSync({ entryPoints: [path.join(root, 'src/main/perfMonitor.ts')], bundle: true, platform: 'node', outfile: o, logLevel: 'error', alias: { electron: stub } }); return require(o) })()
  const parsed = P2.parsePrometheusMetrics('# TYPE basalt_prompt_tokens_total counter\nbasalt_prompt_tokens_total{model_name="Qwen4"} 1000\nbasalt_prefix_cache_hit_tokens_total{model_name="Qwen4"} 600\nbasalt_prompt_seconds_total{model_name="Qwen4"} 2\nbasalt_generation_tokens_total{model_name="Qwen4"} 300\nbasalt_decode_seconds_total{model_name="Qwen4"} 6.5\n')
  check('metrics: the monitor reads Basalt\'s labeled text and the translation gives the generation speed', M.basaltToLlamaMetrics(parsed)['llamacpp:tokens_predicted_seconds_total'] === 6.5 && Math.round(300 / 6.5) === 46)
}

// ----- against the engines' own sources -----
const clones = { basalt: process.argv[2], caldera: process.argv[3] }
for (const id of ['basalt', 'caldera']) {
  const dir = clones[id]
  if (!dir) continue
  if (!fs.existsSync(dir)) { check(`${id}: the clone ${dir} exists`, false); continue }
  const walk = (d, out = []) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { if (['.git', 'tests', 'node_modules', '.venv'].includes(f.name)) continue; const p = path.join(d, f.name); if (f.isDirectory()) walk(p, out); else if (/\.(cpp|hpp|py|toml|inc|h|cu)$/.test(f.name)) out.push(p) } return out }
  const text = walk(dir).map(f => fs.readFileSync(f, 'utf8')).join('\n')
  const arg = c => c.arg.replace(/^--/, '')
  const known = c => new RegExp(`["'](--)?${arg(c).replace(/-/g, '[-_]')}["']|^${arg(c)}\\.(flag|help)\\s*=`, 'm').test(text) || text.includes('"--' + arg(c) + '"') || text.includes('f"--{') && /(tfs|typical|top-a|xtc|dynatemp|smoothing)/.test(arg(c))
  const unknown = cards[id].params.categories.flatMap(c => c.commands).filter(c => !c.internal && !known(c)).map(c => c.arg)
  check(`${id}: every flag of the card is in the engine's sources`, unknown.length === 0, unknown.join(' '))
  const detect = cards[id].engine.detect.repo
  check(`${id}: the repository files the card detects it by are there`, detect.every(f => fs.existsSync(path.join(dir, f))), detect.filter(f => !fs.existsSync(path.join(dir, f))).join())
}

function finish() {
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
}
