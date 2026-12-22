// Verifies the preset roles of engine cards (extends, keep, app functions) and that the llama.cpp card's
// FULL AUTO / Quick / Manual give what the editor's own baseline gives.
//
//   node scripts/presets-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'presets-verify-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}

const R = bundle('src/shared/cardRules.ts', 'rules')
const L = bundle('src/shared/cardLogic.ts', 'logic')
const E = bundle('src/shared/cardExpr.ts', 'expr')
const B = bundle('src/shared/presetBaselines.ts', 'baselines')
const O = bundle('src/shared/backendOverhead.ts', 'overhead')
const X = bundle('src/shared/cardContext.ts', 'context')
const card = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'llama.cpp.json'), 'utf8'))
const presets = card.params.presets
const cats = card.params.categories
const byId = id => presets.find(p => p.id === id)

// ----- the llama.cpp card's presets against the editor's baseline -----
const cpuInfo = { physicalCores: 8, logicalCores: 16, modelName: 'CPU' }
const backend = { backendKey: 'llama.cpp', name: 'llama.cpp-b9000-cuda', displayName: 'llama.cpp (cuda)' }
const app = (over = {}) => ({
  recommendedThreads: () => B.computeRecommendedThreads(cpuInfo, null),
  kvQuantK: () => B.defaultKvQuantFor(backend.backendKey),
  kvQuantV: () => B.defaultKvQuantVFor(backend.backendKey),
  vramOverheadMB: () => O.defaultVramOverheadForBackend(O.detectBackendRuntimeType(backend)),
  ramOverheadMB: () => O.DEFAULT_RAM_OVERHEAD_MB,
  fitContext: () => null,
  ...over
})
const model = (o = {}) => ({ path: '/m/x.gguf', fileName: 'x.gguf', sizeMB: 1000, arch: 'llama', contextLength: 131072, layers: 40, expertCount: null, expertUsedCount: null, hiddenSize: 4096, headCount: 32, kvHeads: 8, isMoe: false, hasMtp: false, ...o })
const GL = bundle('src/shared/cardGlobals.ts', 'globals')
// What the app supplies: Overrides > Default Context for this model (32768 dense, the model's own for a mixture).
const ctxOf = (args, m, a) => { const base = X.emptyCardContext('linux'); return { ...base, args, model: m, overrides: { ...base.overrides, defaultContext: GL.defaultContextFor({}, !!m?.isMoe, m?.contextLength) }, app: a ?? app() } }
const apply = (id, args, m, a) => R.applyPresetTo(cats, presets, byId(id), args, ctxOf(args, m, a))
const baseline = B.buildQuickEngineBaseline({ cpuInfo, backendKey: backend.backendKey, backendInfo: backend })

const quick = apply('quick', { '--temperature': 0.6 }, model())
const same = Object.entries(baseline).every(([k, v]) => quick[k] === v || (v === false && quick[k] === undefined))
check('Quick gives the editor baseline (threads, batch sizes, KV type, overheads, switches)', same, JSON.stringify(Object.entries(baseline).filter(([k, v]) => quick[k] !== v)))
check('Quick caps the context of a dense model at 32768 and puts every layer on the GPU', quick['--ctx-size'] === 32768 && String(quick['--gpu-layers']) === '40', JSON.stringify([quick['--ctx-size'], quick['--gpu-layers']]))
check('Quick leaves sampling and an existing context alone', apply('quick', { '--ctx-size': 4096, '--top-k': 20 }, model())['--ctx-size'] === 4096 && quick['--temperature'] === 0.6 && apply('quick', { '--top-k': 20 }, model())['--top-k'] === 20)
check('Quick keeps --gpu-layers unset for a MoE model and uses the app\'s memory-aware context', (() => {
  const q = apply('quick', { '--gpu-layers': 12 }, model({ isMoe: true }), app({ fitContext: cap => 90000 }))
  return q['--gpu-layers'] === undefined && q['--ctx-size'] === 90000
})())
check('without model data Quick sets no context and, as the editor does, 120 layers', (() => { const q = apply('quick', {}, null); return q['--ctx-size'] === undefined && String(q['--gpu-layers']) === '120' })())
const auto = apply('fullauto', { '--ctx-size': 4096 }, model())
check('FULL AUTO is Quick plus automatic context fill and ignoring the context override', auto['__autoCtxFill'] === 'auto' && auto['__ignoreCtxOverride'] === true && auto['--threads'] === quick['--threads'] && auto['--ctx-size'] === 32768 && auto.__lastPreset === 'fullauto')
const manual = apply('clear', { '--threads': 8, '--ctx-size': 8192, '--flash-attn': 'on', '--temperature': 0.7, '--top-p': 0.9, '--mmproj': '/m/p.gguf', '--host': '0.0.0.0', '--api-key': 'k', '__customArgs': '--x', '__yarnAutoScale': true, '__vramOverheadMB': 900, '__mmprojOffloadMode': 'on', '__lastSamplingPreset': 'p' }, model())
check('Manual clears what the engine tunes and the bookkeeping, and keeps sampling, projector, server address, custom arguments',
  manual['--threads'] === undefined && manual['--ctx-size'] === undefined && manual['--flash-attn'] === undefined && manual['__yarnAutoScale'] === undefined && manual['__vramOverheadMB'] === undefined &&
  manual['--temperature'] === 0.7 && manual['--top-p'] === 0.9 && manual['--mmproj'] === '/m/p.gguf' && manual['--host'] === '0.0.0.0' && manual['--api-key'] === 'k' && manual['__customArgs'] === '--x' && manual['__mmprojOffloadMode'] === 'on' && manual['__lastSamplingPreset'] === 'p' &&
  manual['__autoCtxFill'] === 'off' && manual['__ignoreCtxOverride'] === false && manual.__lastPreset === 'clear', JSON.stringify(manual))
check('the card has the three roles, listed so that extends resolves', ['auto', 'quick', 'manual'].every(r => presets.some(p => p.role === r)) && byId('fullauto').extends === 'quick')

// ----- the Strata card's presets against the editor's baseline -----
{
  const S = bundle('src/shared/strata.ts', 'strata')
  const sc = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'strata.json'), 'utf8'))
  const sp = sc.params.presets
  const run = (id, args, m, family) => R.applyPresetTo(sc.params.categories, sp, sp.find(p => p.id === id), args, { ...X.emptyCardContext('linux'), args, model: m, app: { engineFamily: () => family } })
  const before = { '--host': '0.0.0.0', '--api-key': 'k', '--context': 99999, '--kv': 'fp16', '--mtp': 'off', '__yarnAutoScale': true, '__ctxUse2xIncrements': true }
  for (const [family, ctxLen] of [[null, 131072], ['qwen', 8192], ['hy4-flash', 262144], ['inkling-2-mini', null]]) {
    const want = S.buildStrataQuickBaseline({ contextLength: ctxLen, family })
    const q = run('quick', before, ctxLen ? model({ contextLength: ctxLen }) : null, family)
    check(`Strata Quick for ${family ?? 'no family'} / ${ctxLen ?? 'no context'} is the shared baseline on top of host and key`,
      q['--context'] === want['--context'] && q['--kv'] === want['--kv'] && q['--host'] === '0.0.0.0' && q['--api-key'] === 'k' && q['--mtp'] === undefined && q['__yarnAutoScale'] === undefined && q.__lastPreset === 'quick', JSON.stringify(q))
  }
  const fitted = fit => R.applyPresetTo(sc.params.categories, sp, sp.find(p => p.id === 'quick'), before, { ...X.emptyCardContext('linux'), args: before, model: model({ contextLength: 262144, isMoe: true }), overrides: { ...X.emptyCardContext('linux').overrides, defaultContext: 262144 }, app: { engineFamily: () => 'qwen', fitContext: () => fit } })
  check('Strata Quick takes the memory-aware context where the app tells it, the default context where it does not', fitted(196608)['--context'] === 196608 && fitted(null)['--context'] === 262144)
  const fa = run('fullauto', before, model(), 'qwen')
  check('Strata FULL AUTO keeps only host and key', JSON.stringify(Object.keys(fa).sort()) === JSON.stringify(['--api-key', '--host', '__lastPreset']) && fa.__lastPreset === 'fullauto', JSON.stringify(fa))
  check('Strata has FULL AUTO and Quick and no Manual', sp.map(p => p.role).sort().join() === 'auto,quick')
}

// ----- the format -----
const minimal = presetsRaw => ({ cardVersion: 1, id: 'x-eng', label: 'X', engine: { detect: { files: ['run'] }, folder: 'X' }, launch: { file: 'run.sh', argv: ['{params}'] },
  params: { categories: [{ name: 'A', commands: [{ arg: '--a', label: 'A', type: 'number' }, { arg: '--b', label: 'B', type: 'boolean' }, { arg: '--c', label: 'C', type: 'string' }] }], presets: presetsRaw } })
const C = bundle('src/shared/engineCard.ts', 'card')
const errs = p => C.validateEngineCard(minimal(p)).errors.join(' | ')
check('roles: one of auto, quick, manual, each used once', /role: must be one of/.test(errs([{ id: 'p', name: 'P', role: 'fast', args: {} }])) && /role: "quick" is used twice/.test(errs([{ id: 'p', name: 'P', role: 'quick', args: {} }, { id: 'q', name: 'Q', role: 'quick', args: {} }])) && errs([{ id: 'p', name: 'P', role: 'quick', args: {} }]) === '')
check('extends names an earlier preset', /extends: must be the id of a preset listed before/.test(errs([{ id: 'p', name: 'P', extends: 'q', args: {} }, { id: 'q', name: 'Q', args: {} }])) && errs([{ id: 'q', name: 'Q', args: { '--a': 1 } }, { id: 'p', name: 'P', extends: 'q', args: {} }]) === '')
check('keep names parameters or categories, and warns without replace', /"--zz" is not a parameter/.test(errs([{ id: 'p', name: 'P', mode: 'replace', keep: ['--zz'], args: {} }])) && /"category:Z" is not a category/.test(errs([{ id: 'p', name: 'P', mode: 'replace', keep: ['category:Z'], args: {} }])) &&
  C.validateEngineCard(minimal([{ id: 'p', name: 'P', keep: ['--a'], args: {} }])).warnings.some(w => /only matters with mode "replace"/.test(w)))
check('app functions are known to the checker, and a bad one is refused', errs([{ id: 'p', name: 'P', args: { '--a': { expr: 'recommendedThreads()' } } }]) === '' && /unknown function/.test(errs([{ id: 'p', name: 'P', args: { '--a': { expr: 'nope()' } } }])))
check('app functions: null where the app does not supply them, the app\'s value where it does', E.evalSource('recommendedThreads()', X.emptyCardContext('linux')) === null && E.evalSource('fitContext(10) + 1', { ...X.emptyCardContext('linux'), app: { fitContext: n => n * 2 } }) === 21)
const small = minimal([{ id: 'q', name: 'Q', role: 'quick', args: { '--a': 5, '--b': true } }, { id: 'f', name: 'F', role: 'auto', extends: 'q', args: { '--a': 9 } }, { id: 'm', name: 'M', role: 'manual', mode: 'replace', keep: ['--c'], args: {} }])
const sc = C.validateEngineCard(small).card
const run = (id, args) => R.applyPreset(sc, sc.params.presets.find(p => p.id === id), args, X.emptyCardContext('linux'))
const f = run('f', {})
check('extends: the parent applies first, the preset overrides it', f['--a'] === 9 && f['--b'] === true)
const m = run('m', { '--a': 1, '--b': true, '--c': 'keep me', '--host': 'h' })
check('keep: the kept flag survives a replace, the rest goes, undeclared arguments stay', m['--c'] === 'keep me' && m['--a'] === undefined && m['--b'] === undefined && m['--host'] === 'h')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
