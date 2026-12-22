// Verifies the global Default Context setting (Overrides > Default Context): its resolver (switch, slider value, cap at
// the model's own context, 0 = leave it to the engine) and what the Quick preset of every built-in engine card asks
// for with it.
//
//   node scripts/default-context-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'default-ctx-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const G = bundle('src/shared/cardGlobals.ts', 'globals')
const C = bundle('src/shared/engineCard.ts', 'card')
const K = bundle('src/shared/cardContext.ts', 'ctx')
const R = bundle('src/shared/cardRules.ts', 'rules')
const read = f => JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards', f + '.json'), 'utf8'))

// ----- the resolver -----
const f = G.defaultContextFor
check('dense models default to 32768', f({}, false, 262144) === 32768)
check('mixtures of experts default to the model\'s own context', f({}, true, 262144) === 262144)
check('a value above the model\'s own context is capped at it', f({ defaultContextDense: 100000 }, false, 8192) === 8192)
check('a value below it stands', f({ defaultContextDense: 16384 }, false, 262144) === 16384)
check('0 leaves the context to the engine', f({ defaultContextDense: 0 }, false, 262144) === 0 && f({ defaultContextMoeMax: false, defaultContextMoe: 0 }, true, 262144) === 0)
check('the switch takes the model\'s own context whatever the value is', f({ defaultContextDenseMax: true, defaultContextDense: 4096 }, false, 131072) === 131072)
check('a mixture\'s slider applies once its switch is off', f({ defaultContextMoeMax: false, defaultContextMoe: 65536 }, true, 262144) === 65536)
check('an unknown model has no context to cap at: the switch gives 32768, a value stands', f({ defaultContextDenseMax: true }, false, null) === 32768 && f({ defaultContextDense: 20000 }, false, null) === 20000)

// ----- every built-in card's Quick -----
const ctxFor = (isMoe, contextLength, md) => {
  const c = K.emptyCardContext('linux')
  c.model = { path: '/m/a.gguf', fileName: 'a.gguf', sizeMB: 4000, arch: 'qwen35', contextLength, layers: 64, expertCount: isMoe ? 256 : 0, expertUsedCount: null, hiddenSize: 4096, headCount: 32, kvHeads: 8, isMoe }
  c.overrides = { ...c.overrides, defaultContext: f(md, isMoe, contextLength) }
  return c
}
const cards = {
  ares: C.validateEngineCard(read('ares')).card,
  'llama.cpp': C.validateEngineCard(read('llama.cpp'), { native: true }).card,
  strata: C.validateEngineCard(read('strata'), { native: true }).card,
  basalt: C.validateEngineCard(read('basalt')).card,
  caldera: C.validateEngineCard(read('caldera')).card
}
const ARG = { ares: '--context', 'llama.cpp': '--ctx-size', strata: '--context', basalt: '--max-context', caldera: '--max-context' }
for (const [id, card] of Object.entries(cards)) {
  const quick = card.params.presets.find(p => p.role === 'quick')
  const run = (isMoe, len, md, args) => R.applyPreset(card, quick, args || {}, ctxFor(isMoe, len, md))[ARG[id]]
  check(`${id}: Quick gives a dense model 32768`, run(false, 262144, {}) === 32768, String(run(false, 262144, {})))
  check(`${id}: Quick caps a dense model at its own context`, run(false, 8192, {}) === 8192)
  check(`${id}: Quick gives a mixture of experts the model's own context`, run(true, 262144, {}) === 262144, String(run(true, 262144, {})))
  check(`${id}: a lower setting lowers it`, run(false, 262144, { defaultContextDense: 16384 }) === 16384 && run(true, 262144, { defaultContextMoeMax: false, defaultContextMoe: 65536 }) === 65536)
  check(`${id}: a setting above the model's context is capped at it`, run(false, 8192, { defaultContextDense: 100000 }) === 8192)
  check(`${id}: 0 leaves the context unset`, run(false, 262144, { defaultContextDense: 0 }) === undefined && run(true, 262144, { defaultContextMoeMax: false, defaultContextMoe: 0 }) === undefined)
}
check('the llama.cpp Quick keeps a context the Template already has', R.applyPreset(cards['llama.cpp'], cards['llama.cpp'].params.presets.find(p => p.role === 'quick'), { '--ctx-size': 65536 }, ctxFor(false, 262144, {}))['--ctx-size'] === 65536)
check('no card says anything about the model\'s context in a note', !['ares', 'strata', 'basalt', 'caldera'].some(id => cards[id].params.blocks.some(b => b.kind === 'context' && b.note)))
check('Ares has no context setting of its own on its Overrides page', !(cards.ares.overrides?.sections ?? []).length)

// ----- an override field that forces nothing (a setting only a card's own expressions read) -----
const raw = read('ares')
raw.overrides = { global: raw.overrides.global, sections: [{ id: 'x', title: 'X', fields: [{ id: 'dense', label: 'Dense', type: 'number', min: 0, max: 100, default: 5, widget: 'slider', step: 5 }] }] }
const withSetting = C.validateEngineCard(raw)
check('an override field without applyTo is valid when it has a default', withSetting.errors.length === 0, withSetting.errors.join('; '))
const noDefault = JSON.parse(JSON.stringify(raw)); delete noDefault.overrides.sections[0].fields[0].default
check('one without a default is refused', C.validateEngineCard(noDefault).errors.some(e => /needs a "default"/.test(e)))
check('it forces nothing on a Template', Object.keys(R.overrideArgsFor(withSetting.card, { dense: 50 }, {}, K.emptyCardContext('linux'))).length === 0)

// ----- the 2x increments switch of each slider is kept, and the slider reads it -----
const ipcSrc = fs.readFileSync(path.join(root, 'src/main/ipc.ts'), 'utf8')
const overridesSrc = fs.readFileSync(path.join(root, 'src/renderer/src/components/OverridesView.tsx'), 'utf8')
for (const key of ['defaultContextDense2x', 'defaultContextMoe2x']) {
  check(`${key} is defaulted, loaded and saved`, (ipcSrc.match(new RegExp(key, 'g')) || []).length >= 4 && ipcSrc.includes(`${key}: !!defaults.${key}`))
  check(`${key} drives the Default Context slider`, overridesSrc.includes(`'${key}'`))
}
check('the slider uses the 2x ladder when switched on', /use2xIncrements=\{k\.use2x\} ladderSteps=\{CONTEXT_POWER_OF_TWO_STEPS\}/.test(overridesSrc))
check('switching on snaps the value to the ladder', /snapToNearestPowerOfTwo\(k\.value, ladderUpTo\(1048576/.test(overridesSrc))

// ----- the 2x ladder keeps 0 -----
const CF2 = bundle('src/renderer/src/utils/contextFormat.ts', 'ctxformat')
const same2 = (a, b) => JSON.stringify(a) === JSON.stringify(b)
check('a slider that can be 0 has 0 as the first stop of its ladder', CF2.ladderStops(1048576, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0)[0] === 0 && CF2.ladderStops(1048576, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0)[1] === 2048)
check('a slider that cannot be 0 has no 0 stop', CF2.ladderStops(131072, CF2.CONTEXT_POWER_OF_TWO_STEPS, 2048)[0] === 2048 && !CF2.ladderStops(131072, CF2.CONTEXT_POWER_OF_TWO_STEPS, 2048).includes(0))
check('the other stops are the same as before, the limit still the last one', same2(CF2.ladderStops(128000, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0).slice(-3), [32768, 65536, 128000]) && same2(CF2.ladderStops(100000, undefined, 2048), CF2.ladderUpTo(100000, undefined, 2048)))
check('typing 0 with 2x increments on keeps 0, it does not snap to 2048', CF2.snapTypedContext(0, CF2.ladderStops(1048576, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0)) === 0 && CF2.snapTypedContext(0, CF2.ladderStops(131072, CF2.CONTEXT_POWER_OF_TWO_STEPS, 2048)) === 0)
check('typing any other number still snaps to the nearest stop', CF2.snapTypedContext(5000, CF2.ladderStops(1048576, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0)) === 4096 && CF2.snapTypedContext(1500, CF2.ladderStops(1048576, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0)) === 2048)
check('0 is on the ladder of a slider that can be 0 (the slider lands on it)', CF2.indexOnLadder(0, CF2.ladderStops(1048576, CF2.CONTEXT_POWER_OF_TWO_STEPS, 0)) === 0)
const sliderSrc = fs.readFileSync(path.join(root, 'src/renderer/src/components/HybridSlider.tsx'), 'utf8')
check('the slider uses the 0-keeping helpers for its stops and for typed numbers', /ladderStops\(max, ladderSteps, min\)/.test(sliderSrc) && /snapTypedContext\(n, steps\)/.test(sliderSrc))

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
