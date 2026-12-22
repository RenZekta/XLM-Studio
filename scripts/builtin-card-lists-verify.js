// Verifies that the built-in cards (llama.cpp, Strata) work with the parameter lists an agent
// and the editors read: the schema the editors load from them, and the Common and Full lists of
// the display-parameters-common / display-parameters-full tools.
//
//   node scripts/builtin-card-lists-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lists-'))
// One bundle, so the control layer and the card loader share their state.
fs.writeFileSync(path.join(tmp, 'entry.ts'), [
  `export * as Card from '${root}/src/shared/engineCard'`, `export * as Strata from '${root}/src/shared/strata'`,
  `export * as Control from '${root}/src/main/mcpControl'`,
  `export * as Cards from '${root}/src/main/engineCards'`, `export * as Logic from '${root}/src/shared/cardLogic'`
].join('\n'))
const allOut = path.join(tmp, 'all.js')
esbuild.buildSync({ entryPoints: [path.join(tmp, 'entry.ts')], bundle: true, platform: 'node', outfile: allOut, logLevel: 'error', external: ['electron'] })
const { Card, Strata, Control, Cards, Logic } = require(allOut)

// The Common view of each built-in card, pinned here: the editors and the MCP tools read it from the cards.
const LLAMA_COMMON = new Set([
  '--ctx-size', '--threads', '--gpu-layers', '--batch-size', '--ubatch-size', '--parallel', '--flash-attn', '--temperature', '--top-p', '--min-p', '--top-k',
  '--load-mode', '--cache-type-k', '--cache-type-v', '--kv-offload', '--kv-unified', '--keep', '--seed'
])
const STRATA_COMMON_FLAGS = new Set(['--vision', '--context', '--kv', '--kv-streaming', '--rope-scaling', '--rope-scale', '--parallel', '--low-ram'])
const strataIsCommon = (flag, category) => STRATA_COMMON_FLAGS.has(flag) || category === 'Speculative Decoding'

const read = n => JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', n + '.json'), 'utf-8'))
const cards = { 'llama.cpp': Card.validateEngineCard(read('llama.cpp'), { native: true }).card, strata: Card.validateEngineCard(read('strata'), { native: true }).card }
const schemas = { 'llama.cpp': Card.engineCommandsSchema(cards['llama.cpp']), strata: Card.engineCommandsSchema(cards.strata) }
const flat = s => s.categories.flatMap(c => c.commands)

for (const [name, card] of Object.entries(cards)) {
  const schema = schemas[name]
  const all = flat(card.params), listed = flat(schema)
  check(`${name}: the schema the editors load has no internal switch`, listed.every(c => !c.internal) && all.some(c => c.internal) && listed.length === all.filter(c => !c.internal).length)
  check(`${name}: every flag in the schema is listed once`, new Set(listed.map(c => c.arg)).size === listed.length)
  check(`${name}: nothing but the UI data is added to the parameter list`, listed.every(c => c.label && c.description && c.type))
  const bound = new Set()
  for (const b of card.params.blocks ?? []) for (const a of [b.arg, b.ladder, ...(b.checks ?? []).map(c => c.arg), ...(b.fields ?? [])]) if (a) bound.add(a)
  check(`${name}: what the blocks name is in the card, and the switches are the only hidden-only ones`, [...bound].every(a => all.some(c => c.arg === a)))
  check(`${name}: a card without "native" keeps its internal switches in its schema (custom cards)`, flat(Card.engineCommandsSchema({ ...card, native: undefined })).length === all.length)
}

const ctrl = Control
const templates = []
const schemaByKey = { 'llama.cpp': schemas['llama.cpp'], Strata: schemas.strata }
const fakeDeps = {
  listTemplates: () => templates,
  listBackends: async () => [
    { backendKey: 'llama.cpp', engine: 'llama.cpp', name: 'llama.cpp', path: '/e/llama.cpp/x', version: 'b1' },
    { backendKey: 'Strata', engine: 'strata', name: 'Strata', path: '/e/Strata/x', version: 'main' }
  ],
  loadSettings: async () => ({ globalBackend: { backendKey: 'llama.cpp' }, globalEngineBackends: { strata: { backendKey: 'Strata' } }, modelDefaults: {} }),
  getCommands: async key => schemaByKey[key] ?? null,
  // What the detection of projectors and speculation reads: the model has a projector next to it and native MTP.
  listModels: async () => [{ models: [{ path: '/m/a.gguf', name: 'a.gguf' }], mmproj: { name: 'proj.gguf', path: '/m/proj.gguf', size: 1 } }],
  getGgufMetadata: async () => ({ hasNativeMtp: true }),
  detectSpeculation: async () => ({ candidates: [{ method: 'native-mtp', label: 'Native MTP', reason: 'The model has its own MTP head.' }] })
}
ctrl.initControlLayer(new Proxy(fakeDeps, { get: (t, k) => (k in t ? t[k] : async () => null) }))

const llamaArgs = { '--ctx-size': 32768, '--temperature': 0.6, '--top-p': 0.95, '--n-gpu-layers': 'auto', '--threads': 8, '--cache-type-k': 'q8_0', '--mmproj': '/m/proj.gguf', '--rope-scaling': 'yarn', '--spec-type': 'draft-mtp', __lastPreset: 'x' }
templates.push({ id: 't1', name: 'Llama T', engine: 'llama.cpp', modelPath: '/m/a.gguf', backendKey: 'llama.cpp', args: llamaArgs })
templates.push({ id: 't2', name: 'Strata T', engine: 'strata', modelPath: '/m/a.gguf', backendKey: 'Strata', args: { '--context': 65536, '--drafter': 'mtp', '--port': 8080, '--family': 'qwen' } })

;(async () => {
  const run = async (fn, name) => { try { return await fn({ template: name }) } catch (e) { if (process.env.STACK) console.log(e.stack.split('\n').slice(0, 4).join('\n')); return { thrown: e.message } } }
  const lc = await run(ctrl.toolDisplayParametersCommon, 'Llama T')
  const lf = await run(ctrl.toolDisplayParametersFull, 'Llama T')
  check('llama.cpp Common: the tool answers', !lc.thrown && Array.isArray(lc.parameters), lc.thrown)
  check('llama.cpp Full: the tool answers', !lf.thrown && Array.isArray(lf.parameters), lf.thrown)
  if (!lc.thrown && !lf.thrown) {
    const cf = lc.parameters.map(p => p.flag), ff = lf.parameters.map(p => p.flag)
    check('llama.cpp Common: only flags of the Common set, all of them that are set', cf.every(f => LLAMA_COMMON.has(f) || f === 'custom-args') && cf.includes('--ctx-size') && cf.includes('--temperature'), cf.join())
    check('llama.cpp Full: every stored flag, no internal marker', Object.keys(llamaArgs).filter(k => !k.startsWith('__')).every(k => ff.includes(k)) && !ff.some(f => f.startsWith('__')), ff.join())
    check('llama.cpp Full: a superset of Common', cf.every(f => ff.includes(f)) && ff.length > cf.length)
    const ctx = lf.parameters.find(p => p.flag === '--ctx-size')
    check('llama.cpp lists: labels, types and options come from the new card', ctx.label === 'Context Size' || (ctx.label && ctx.label !== '--ctx-size'), JSON.stringify(ctx))
    check('llama.cpp lists: the internal context switches are not parameters of the list', !ff.includes('--ctx-2x') && !ff.includes('--ctx-fill') && !ff.includes('--yarn-auto'))
    check('llama.cpp lists: the toggles section is in both views', Array.isArray(lc.toggles) && lc.toggles.length === lf.toggles.length && lc.toggles.some(t => t.key === 'spec-decode'))
  }
  const sc = await run(ctrl.toolDisplayParametersCommon, 'Strata T')
  const sf = await run(ctrl.toolDisplayParametersFull, 'Strata T')
  check('Strata Common and Full: the tool answers', !sc.thrown && !sf.thrown, sc.thrown || sf.thrown)
  if (!sc.thrown && !sf.thrown) {
    const cf = sc.parameters.map(p => p.flag), ff = sf.parameters.map(p => p.flag)
    const strataCats = schemas.strata.categories
    const shouldBeCommon = Object.keys(templates[1].args).filter(k => strataCats.some(c => c.commands.some(x => x.arg === k && strataIsCommon(x.arg, c.name))))
    check('Strata Common: exactly the set flags its Common rule picks', shouldBeCommon.length > 0 && shouldBeCommon.every(f => cf.includes(f)) && cf.every(f => shouldBeCommon.includes(f) || f === 'custom-args'), cf.join())
    check('Strata Full: every stored flag', Object.keys(templates[1].args).every(k => ff.includes(k)))
    check('Strata lists: the internal YaRN and ladder switches are not in the list', !ff.includes('--yarn-auto') && !ff.includes('--ctx-2x'))
  }
  // The native editors draw a row with a "widget" through the card widgets, so a widget on a built-in
// card changes that editor. Only the rows listed here carry one.
const allowedWidgets = { 'llama.cpp': new Set(['--ctx-size', '--gpu-layers', '--threads', '--temperature', '--top-p', '--top-k', '--min-p']), strata: new Set(['--context']) }
for (const [name, card] of Object.entries(cards)) {
  const withWidget = flat(card.params).filter(c => c.widget).map(c => c.arg)
  check(`${name}: widgets only on rows its editor already draws as a slider`, withWidget.every(a => allowedWidgets[name].has(a)) && withWidget.length > 0, withWidget.join())
}
// The Common rule of Strata reads categories by name; the cards keep them.
  const strataCommonFlags = flat(schemas.strata).filter(c => schemas.strata.categories.some(k => k.commands.includes(c) && strataIsCommon(c.arg, k.name))).map(c => c.arg)
  check('Strata: the Common set is not empty and has the context size', strataCommonFlags.includes('--context'), strataCommonFlags.slice(0, 8).join())


  // ----- the Common view of engine cards -----
  // The sets the native editors use are the sets the built-in cards carry.
  const commonOf = c => new Set(flat(c.params).filter(x => x.common).map(x => x.arg))
  const llamaExpected = new Set(flat(cards['llama.cpp'].params).map(x => x.arg).filter(a => LLAMA_COMMON.has(a)))
  check('llama.cpp card: the common parameters are the editor\'s Common set', commonOf(cards['llama.cpp']).size > 0 && [...llamaExpected].every(a => commonOf(cards['llama.cpp']).has(a)) && [...commonOf(cards['llama.cpp'])].every(a => llamaExpected.has(a)), [...commonOf(cards['llama.cpp'])].join())
  const strataExpected = new Set(cards.strata.params.categories.flatMap(c => c.commands.filter(x => !x.internal && strataIsCommon(x.arg, c.name)).map(x => x.arg)))
  check('Strata card: the common parameters are what its editor\'s Common rule picks', commonOf(cards.strata).size > 0 && [...strataExpected].every(a => commonOf(cards.strata).has(a)) && [...commonOf(cards.strata)].every(a => strataExpected.has(a)))
  const beeCommon = read('beellama').params.categories.flatMap(c => c.commands).filter(x => x.common).map(x => x.arg)
  check('BeeLlama card: the KV precision tail is in the Common view of its editor', beeCommon.join() === '--kv-tail-tokens', beeCommon.join())
  check('the built-in cards\' composite blocks are in their Common view', ['llama.cpp', 'strata'].every(n => cards[n].params.blocks.filter(b => ['context', 'mmproj', 'speculation', 'sampling'].includes(b.kind)).every(b => Logic.blockInCommon(b, commonOf(cards[n])))))

  const cardDir = path.join(tmp, 'cards'); fs.mkdirSync(cardDir)
  const mini = (id, commonArgs) => ({
    cardVersion: 1, id, label: id, engine: { detect: { files: ['run'] }, folder: id },
    launch: { file: 'run', argv: ['--model', '{model}', '--port', '{port}', '{params}'], ready: { http: '/health' } },
    params: { categories: [{ name: 'All', commands: ['--a', '--b', '--c', '--d'].map(arg => ({ arg, label: arg.slice(2).toUpperCase(), description: 'x', type: 'number', min: 0, max: 10, ...(commonArgs.includes(arg) ? { common: true } : {}) })).concat([{ arg: '--sw', label: 'Switch', description: 'x', type: 'boolean', internal: true, common: true }]) }] }
  })
  fs.writeFileSync(path.join(cardDir, 'withcommon.json'), JSON.stringify(mini('withcommon', ['--a', '--b'])))
  fs.writeFileSync(path.join(cardDir, 'nocommon.json'), JSON.stringify(mini('nocommon', [])))
  Cards.initEngineCards(path.join(root, 'resources', 'engine-cards'), cardDir, () => {})
  const cardSchema = id => Card.engineCommandsSchema(Cards.engineCardOf(id))
  schemaByKey.withcommon = cardSchema('withcommon'); schemaByKey.nocommon = cardSchema('nocommon')
  fakeDeps.listBackends = async () => ['withcommon', 'nocommon'].map(k => ({ backendKey: k, engine: k, name: k, path: '/e/' + k + '/x', version: 'main' }))
  const stored = { '--a': 1, '--b': 2, '--c': 3, '--d': 4, '--sw': true, __lastPreset: 'p' }
  templates.push({ id: 'w', name: 'With', engine: 'withcommon', modelPath: '/m/a.gguf', backendKey: 'withcommon', args: { ...stored } })
  templates.push({ id: 'n', name: 'No', engine: 'nocommon', modelPath: '/m/a.gguf', backendKey: 'nocommon', args: { ...stored } })
  const wc = await run(Control.toolDisplayParametersCommon, 'With'), wf = await run(Control.toolDisplayParametersFull, 'With')
  check('card with common parameters: Common shows only those stored values', !wc.thrown && wc.parameters.map(p => p.flag).join() === '--a,--b', wc.thrown || JSON.stringify(wc.parameters.map(p => p.flag)))
  check('card with common parameters: Full shows every stored value, marks the common ones and the internal switch', !wf.thrown && wf.parameters.length === 5 && wf.parameters.find(p => p.flag === '--a').common === true && wf.parameters.find(p => p.flag === '--c').common === false && wf.parameters.find(p => p.flag === '--sw').internal === true)
  const nc = await run(Control.toolDisplayParametersCommon, 'No'), nf = await run(Control.toolDisplayParametersFull, 'No')
  check('card with none marked: Common and Full are the same list, and the note says why', !nc.thrown && nc.parameters.length === nf.parameters.length && /marks no parameter as common/.test(nc.note), nc.thrown || nc.note)
  const lw = await Control.toolListEngineParameters({ engine: 'withcommon', view: 'common' })
  const lwf = await Control.toolListEngineParameters({ engine: 'withcommon' })
  check('list-engine-parameters: view common lists only the common parameters, full all of them', lw.parameters.map(p => p.arg).join() === '--a,--b' && lwf.parameters.length === 5 && lwf.parameters.filter(p => p.common).length === 2 && lw.hasCommonView === true, JSON.stringify(lw.parameters.map(p => p.arg)))
  const ln = await Control.toolListEngineParameters({ engine: 'nocommon', view: 'common' })
  check('list-engine-parameters: a card with none marked answers common with everything and says so', ln.parameters.length === 5 && /full list/.test(ln.note))
  const lb = await Control.toolListEngineParameters({ engine: 'llama.cpp', view: 'common' })
  check('list-engine-parameters: the built-in llama.cpp common list is the editor\'s Common set', lb.parameters.every(p => LLAMA_COMMON.has(p.arg)) && lb.parameters.length === llamaExpected.size)
  let badView = false; try { await Control.toolListEngineParameters({ engine: 'llama.cpp', view: 'some' }) } catch { badView = true }
  check('list-engine-parameters: an unknown view is refused', badView)
  check('card caps: a Common view only when the card marks parameters', Card.cardToEngineDef(Cards.engineCardOf('withcommon')).caps.paramViewModes === true && Card.cardToEngineDef(Cards.engineCardOf('nocommon')).caps.paramViewModes === false)
  const eng = await Control.toolInfoEngines()
  check('info-engines: lists installs with the engine to ask list-engine-parameters about', Array.isArray(eng.backends) && eng.backends.every(b => b.engine && b.backendKey))
  check('the old tool name is gone', !Control.TOOL_DEFS.some(t => t.name === 'info-backends') && Control.TOOL_DEFS.some(t => t.name === 'info-engines'))

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
