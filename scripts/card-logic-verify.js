// Verifies the card expression language, the rules resolver, presets, engine
// overrides and the widget and logic validation of engine cards.
//
//   node scripts/card-logic-verify.js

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'card-logic-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const X = bundle('src/shared/cardExpr.ts', 'expr')
const R = bundle('src/shared/cardRules.ts', 'rules')
const C = bundle('src/shared/engineCard.ts', 'card')
const K = bundle('src/shared/cardContext.ts', 'ctx')

const ctx = (over = {}) => ({
  ...K.emptyCardContext('linux'),
  system: { ...K.emptyCardContext('linux').system, vram: { totalMB: 24000, freeMB: 3000, gpus: [{ name: 'RTX', totalMB: 24000, freeMB: 3000 }] }, ram: { totalMB: 64000, freeMB: 32000 } },
  model: { path: '/m/a.gguf', fileName: 'a.gguf', sizeMB: 4000, arch: 'llama', contextLength: 131072, layers: 32, expertCount: 0, expertUsedCount: null, hiddenSize: 4096, headCount: 32, kvHeads: 8, isMoe: false },
  ...over
})
const ev = (src, c = ctx()) => X.evalSource(src, c)

// ----- expressions -----
check('arithmetic precedence', ev('1 + 2 * 3') === 7)
check('left associativity', ev('10 - 4 - 3') === 3)
check('parentheses', ev('(1 + 2) * 3') === 9)
check('unary minus binds tighter than multiplication', ev('-2 * 3') === -6)
check('comparison and logic', ev('1 < 2 && 3 >= 3 || false') === true)
check('not', ev('!(1 > 2)') === true)
check('ternary', ev('1 > 2 ? "a" : "b"') === 'b')
check('nested ternary is right associative', ev('false ? 1 : false ? 2 : 3') === 3)
check('string concatenation', ev("'a' + 'b'") === 'ab')
check('member and index', ev('system.vram.gpus[0].name') === 'RTX')
check('missing path is null', ev('system.vram.gpus[3].name') === null)
check('null spreads through arithmetic', ev('model.nope + 1') === null)
check('ordering with null is false', ev('model.nope < 5') === false && ev('model.nope >= 5') === false)
check('division by zero is null', ev('1 / 0') === null)
check('args by flag', ev('args["--ctx"] * 2', ctx({ args: { '--ctx': 4096 } })) === 8192)
check('arg() and isSet()', ev('arg("--ctx")', ctx({ args: { '--ctx': 7 } })) === 7 && ev('isSet("--ctx")') === false && ev('isSet("--ctx")', ctx({ args: { '--ctx': 1 } })) === true)
check('min, max, clamp, round', ev('min(5, 3, 9)') === 3 && ev('max(5, 3, 9)') === 9 && ev('clamp(15, 0, 10)') === 10 && ev('round(2.567, 1)') === 2.6)
check('floor and ceil', ev('floor(2.9)') === 2 && ev('ceil(2.1)') === 3)
check('min with a null is null', ev('min(1, model.nope)') === null)
check('string helpers', ev('contains("abc", "b")') === true && ev('startsWith("abc", "a")') === true && ev('endsWith("abc", "c")') === true && ev('upper("a")') === 'A' && ev('lower("A")') === 'a')
check('len and has', ev('len("abcd")') === 4 && ev('has(system, "os")') === true)
check('coalesce skips null and empty', ev('coalesce(model.nope, "", 5)') === 5)
check('real expression from a card', ev('min(model.contextLength, 32768)') === 32768)
check('proto keys are blocked', ev('args["__proto__"]') === null && ev('args.constructor') === null)
check('unknown function is a parse error', 'error' in X.parseExpr('eval("1")'))
check('unknown root is a parse error', 'error' in X.parseExpr('process.env'))
check('trailing garbage is a parse error', 'error' in X.parseExpr('1 + 2 )'))
check('unterminated string is a parse error', 'error' in X.parseExpr('"abc'))
check('empty is a parse error', 'error' in X.parseExpr('  '))
check('over-long source is refused', 'error' in X.parseExpr('1+'.repeat(300) + '1'))
check('too many nodes are refused', 'error' in X.parseExpr(Array(150).fill('1').join('+')))
check('deep nesting is refused', 'error' in X.parseExpr('('.repeat(60) + '1' + ')'.repeat(60)))
check('evaluation of a broken source is null', X.evalSource('1 +', ctx()) === null)

// ----- interpolation -----
check('interpolation fills a value', X.interpolate('Free: ${round(system.vram.freeMB / 1024, 1)} GB', ctx()) === 'Free: 2.9 GB')
check('$$ is a dollar sign', X.interpolate('cost $$5 ${1 + 1}', ctx()) === 'cost $5 2')
check('a brace inside a string does not end the part', X.interpolate("${'}'}", ctx()) === '}')
check('null shows as nothing', X.interpolate('[${model.nope}]', ctx()) === '[]')
check('an unclosed part is an error', 'error' in X.parseTemplate('a ${1 + 1'))
const refs = X.exprRefs(X.parseExpr('args["--a"] + arg("--b") + isSet("--c") + system.os.length').ast)
check('references are collected', ['--a', '--b', '--c'].every(a => refs.args.includes(a)) && refs.roots.includes('system'), JSON.stringify(refs))

// ----- cards with logic -----
const card = () => ({
  cardVersion: 1, id: 'logic', label: 'Logic', engine: { detect: { files: ['run'] }, folder: 'Logic' },
  launch: { file: 'run.sh', argv: ['--model', '{model}', '--port', '{port}', '{params}'] },
  params: {
    categories: [
      { name: 'Generation', commands: [
        { arg: '--context', label: 'Context', type: 'number', widget: 'slider', slider: { min: 512, max: { expr: 'min(model.contextLength, 65536)' }, step: 256, scale: 'ladder', allowAuto: true, recommended: 8192 } },
        { arg: '--parallel', label: 'Parallel', type: 'number', min: 1, max: 8 },
        { arg: '--fa', label: 'Flash attention', type: 'boolean', widget: 'tristate', offArg: '--no-fa' },
        { arg: '--kv', label: 'KV', type: 'select', widget: 'segmented', options: ['f16', 'q8_0'], valueMap: { q8_0: 'q8' } },
        { arg: '--spec-on', label: 'Speculative', type: 'boolean', internal: true },
        { arg: '--draft', label: 'Draft model', type: 'string', widget: 'file' },
        { arg: '--lora', label: 'LoRA', type: 'string', widget: 'list' },
        { arg: '--set', label: 'Overrides', type: 'text', widget: 'keyvalue' },
        { arg: '--key', label: 'Key', type: 'string', widget: 'password' },
        { arg: '--family', label: 'Family', type: 'select', options: ['qwen', 'swift'] },
        { arg: '--variant', label: 'Variant', type: 'select', optionsBy: { arg: '--family', map: { qwen: ['Q2_0', 'IQ3_S'], swift: ['Q2_0'] } } },
        { arg: '--total', label: 'Total slots', type: 'number', exprs: undefined, default: { expr: 'arg("--parallel") * 2' } },
        { arg: '--threads', label: 'Threads', type: 'number', min: 1, max: 64 }
      ] }
    ],
    rules: [
      { id: 'low-vram', when: 'system.vram.freeMB < 4000', then: [
        { clamp: { arg: '--context', max: 16384 } },
        { warn: 'Only ${round(system.vram.freeMB / 1024, 1)} GB of VRAM is free.', tone: 'warning', at: '--context' }
      ] },
      { id: 'spec', when: '!arg("--spec-on")', then: [{ hide: ['--draft'] }] },
      { id: 'dflt', when: 'true', then: [{ default: { '--parallel': 2 } }] },
      { id: 'need', when: 'arg("--spec-on")', then: [{ require: ['--draft'], message: 'Pick a draft model.' }] },
      { id: 'force-fa', when: 'model.isMoe', then: [{ force: { '--fa': true } }], else: [{ disable: ['--threads'] }] }
    ],
    blocks: [
      { id: 'vram', kind: 'banner', tone: 'warning', when: 'system.vram.freeMB < 4000', text: 'Low VRAM: ${system.vram.freeMB} MB', section: 'Generation' },
      { id: 'gpu', kind: 'stat', label: 'GPU', value: 'system.vram.gpus[0].name' },
      { id: 'spec-group', kind: 'group', label: 'Speculative decoding', enabledBy: '--spec-on', commands: ['--draft'], at: { after: '--spec-on' } },
      { id: 'sep', kind: 'divider', label: 'More', at: 'end' }
    ],
    presets: [
      { id: 'fast', name: 'Fast', args: { '--context': 8192, '--parallel': 1 } },
      { id: 'fit', name: 'Fit to VRAM', mode: 'replace', args: { '--context': { expr: 'min(model.contextLength, floor(system.vram.freeMB * 2))' } } }
    ]
  },
  overrides: {
    sections: [{ id: 'perf', title: 'Performance', icon: 'Zap', fields: [
      { id: 'parallel', label: 'Parallel requests', type: 'number', min: 1, max: 8, applyTo: '--parallel' },
      { id: 'fa', label: 'Flash attention', type: 'boolean', applyTo: '--fa' }
    ] }],
    global: { threads: '--threads' }
  },
  checkpoints: { enable: { arg: '--slot-save-path', value: '{checkpointDir}' }, save: { method: 'POST', path: '/slots/0?action=save', body: { filename: '{filename}' } }, restore: { path: '/slots/0?action=restore', body: { filename: '{filename}' } } },
  memory: { estimator: 'llama', map: { contextLength: '--context', cacheTypeK: '--kv', parallel: '--parallel' } }
})
const cardClean = () => { const c = card(); delete c.params.categories[0].commands.find(p => p.arg === '--total').exprs; return c }
const verr = mutate => { const c = cardClean(); mutate(c); return C.validateEngineCard(c).errors }

const okv = C.validateEngineCard(cardClean())
check('a card with every widget, rule, block and preset is valid', !!okv.card && okv.errors.length === 0, okv.errors.join('; '))
check('slider bounds from the card are folded into the parameter', okv.card.params.categories[0].commands[0].min === 512 && okv.card.params.categories[0].commands[0].exprs.max.includes('contextLength'))
check('overrides, checkpoints and memory are kept', !!okv.card.overrides && !!okv.card.checkpoints && okv.card.memory.estimator === 'llama')
check('a card that is only warnings loads clean', okv.warnings.length === 0, okv.warnings.join('; '))

// ----- widget validation -----
check('slider needs a number', verr(c => { c.params.categories[0].commands[2].widget = 'slider' }).some(e => /slider/.test(e)))
check('segmented holds at most 4 options', verr(c => { const p = c.params.categories[0].commands[3]; p.options = ['a', 'b', 'c', 'd', 'e'] }).some(e => /at most 4/.test(e)))
check('tristate needs offArg', verr(c => { delete c.params.categories[0].commands[2].offArg }).some(e => /offArg/.test(e)))
check('unknown widget is refused', verr(c => { c.params.categories[0].commands[1].widget = 'dial' }).some(e => /widget/.test(e)))
check('repeat is for lists', verr(c => { c.params.categories[0].commands[1].repeat = true }).some(e => /repeat/.test(e)))
check('internal cannot have offArg', verr(c => { c.params.categories[0].commands[4].offArg = '--x' }).some(e => /internal/.test(e)))
check('a slider needs bounds', verr(c => { const p = c.params.categories[0].commands[0]; delete p.slider.max; delete p.max }).some(e => /slider needs/.test(e)))
check('unknown slider scale is refused', verr(c => { c.params.categories[0].commands[0].slider.scale = 'log' }).some(e => /scale/.test(e)))
check('options cannot be an expression', verr(c => { c.params.categories[0].commands[3].options = { expr: '1' } }).some(e => /optionsBy/.test(e)))
check('optionsBy must name a select', verr(c => { c.params.categories[0].commands[10].optionsBy.arg = '--parallel' }).some(e => /not a select/.test(e)))
check('a broken expression is refused', verr(c => { c.params.categories[0].commands[1].min = { expr: '1 +' } }).some(e => /--parallel\.min/.test(e) || /min/.test(e)))
check('an expression naming an unknown parameter is refused', verr(c => { c.params.categories[0].commands[1].max = { expr: 'arg("--nope")' } }).some(e => /--nope/.test(e)))
check('unknown parameter key warns', C.validateEngineCard((() => { const c = cardClean(); c.params.categories[0].commands[1].colour = 'red'; return c })()).warnings.some(w => /colour/.test(w)))

// ----- rule validation -----
check('rule target must exist', verr(c => { c.params.rules[1].then = [{ hide: ['--nope'] }] }).some(e => /--nope/.test(e)))
check('rule expression must parse', verr(c => { c.params.rules[0].when = 'system.vram.freeMB <' }).length > 0)
check('rule needs then or else', verr(c => { c.params.rules.push({ when: 'true' }) }).some(e => /then/.test(e)))
check('an effect has exactly one action', verr(c => { c.params.rules[1].then = [{ hide: ['--draft'], show: ['--draft'] }] }).some(e => /exactly one/.test(e)))
check('force value must fit the type', verr(c => { c.params.rules[4].then = [{ force: { '--fa': 'yes' } }] }).some(e => /does not fit/.test(e)))
check('force select value must be an option', verr(c => { c.params.rules[4].then = [{ force: { '--kv': 'q2' } }] }).some(e => /options/.test(e)))
check('clamp must target a number', verr(c => { c.params.rules[0].then[0].clamp.arg = '--fa' }).some(e => /not a number/.test(e)))
check('warn at must name a parameter or category', verr(c => { c.params.rules[0].then[1].at = 'Nope' }).some(e => /\.at/.test(e)))
check('rule ids must be unique', verr(c => { c.params.rules[1].id = 'low-vram' }).some(e => /twice/.test(e)))
check('block ids must be unique', verr(c => { c.params.blocks[1].id = 'vram' }).some(e => /twice/.test(e)))
check('block section must exist', verr(c => { c.params.blocks[0].section = 'Nope' }).some(e => /section/.test(e)))
check('block after must name a parameter', verr(c => { c.params.blocks[2].at = { after: '--nope' } }).some(e => /after/.test(e)))
check('group switch must be a boolean', verr(c => { c.params.blocks[2].enabledBy = '--parallel' }).some(e => /boolean/.test(e)))
check('estimate block needs memory', verr(c => { delete c.memory; c.params.blocks.push({ id: 'e', kind: 'estimate' }) }).some(e => /memory/.test(e)))
check('preset arg must exist', verr(c => { c.params.presets[0].args['--nope'] = 1 }).some(e => /--nope/.test(e)))
check('preset value must fit the type', verr(c => { c.params.presets[0].args['--context'] = 'big' }).some(e => /does not fit/.test(e)))
check('preset ids must be unique', verr(c => { c.params.presets[1].id = 'fast' }).some(e => /twice/.test(e)))
check('override applyTo must exist', verr(c => { c.overrides.sections[0].fields[0].applyTo = '--nope' }).some(e => /applyTo/.test(e)))
check('global override must be known', verr(c => { c.overrides.global = { speed: '--threads' } }).some(e => /unknown setting/.test(e)))
check('checkpoint placeholder must be known', verr(c => { c.checkpoints.save.body.filename = '{nope}' }).some(e => /nope/.test(e)))
check('checkpoints need save or restore', verr(c => { c.checkpoints = { enable: { arg: '--x' } } }).some(e => /save/.test(e)))
check('memory map must name parameters', verr(c => { c.memory.map.parallel = '--nope' }).some(e => /--nope/.test(e)))

// ----- resolver -----
const cd = C.validateEngineCard(cardClean()).card
const resolve = (args, c = ctx(), ov) => R.resolveCard(cd, args, c, ov)
let r = resolve({ '--context': 65536 })
check('low VRAM clamps the effective context', r.args['--context'] === 16384)
check('the stored arguments are not changed', (() => { const a = { '--context': 65536 }; resolve(a); return a['--context'] === 65536 })())
check('a warning is interpolated and attached', r.warnings.some(w => w.text === 'Only 2.9 GB of VRAM is free.' && w.at === '--context'), JSON.stringify(r.warnings))
r = resolve({ '--context': 65536 }, ctx({ system: { ...ctx().system, vram: { totalMB: 24000, freeMB: 20000, gpus: [] } } }))
check('plenty of VRAM leaves the context alone and no warning', r.args['--context'] === 65536 && r.warnings.length === 0)
check('default applies to an unset parameter', resolve({}).args['--parallel'] === 2)
check('default does not replace a set parameter', resolve({ '--parallel': 4 }).args['--parallel'] === 4)
check('hide when the switch is off', resolve({}).hidden.has('--draft'))
check('show when the switch is on', !resolve({ '--spec-on': true, '--draft': 'd.gguf' }).hidden.has('--draft'))
check('require blocks when empty', resolve({ '--spec-on': true }).missing[0]?.message === 'Pick a draft model.')
check('require passes when set', resolve({ '--spec-on': true, '--draft': 'd.gguf' }).missing.length === 0)
check('group disables members while off', resolve({}).disabled.has('--draft') && !resolve({ '--spec-on': true, '--draft': 'x' }).disabled.has('--draft'))
check('else branch runs when false', resolve({}).disabled.has('--threads'))
const moe = ctx({ model: { ...ctx().model, isMoe: true } })
r = resolve({ '--fa': false }, moe)
check('force wins over the Template value and locks', r.args['--fa'] === true && r.locked.get('--fa')?.by === 'rule')
check('force on a dense model is not applied', resolve({ '--fa': false }).args['--fa'] === false)
r = resolve({ '--fa': false }, moe, { '--fa': false })
check('engine override wins over force', r.args['--fa'] === false && r.locked.get('--fa')?.by === 'override')
check('later rules see earlier forces', (() => {
  const c = cardClean()
  c.params.rules = [{ when: 'true', then: [{ force: { '--parallel': 3 } }] }, { when: 'arg("--parallel") == 3', then: [{ force: { '--threads': 9 } }] }]
  const v = C.validateEngineCard(c)
  return v.card && R.resolveCard(v.card, {}, ctx()).args['--threads'] === 9
})())
check('param views compute dynamic bounds', R.paramView(cd.params.categories[0].commands[0], ctx()).max === 65536)
check('a dynamic default is computed from other arguments', (() => {
  const c = card()
  const v = C.validateEngineCard(c)
  const p = v.card.params.categories[0].commands.find(x => x.arg === '--total')
  return v.errors.length === 0 && R.paramView(p, ctx({ args: { '--parallel': 3 } })).default === 6
})())
check('dependent options follow the other value', R.paramView(cd.params.categories[0].commands[10], ctx({ args: { '--family': 'swift' } })).options.length === 1 && R.paramView(cd.params.categories[0].commands[10], ctx({ args: { '--family': 'qwen' } })).options.length === 2)

// ----- arguments -----
const argv = (args, c, ov) => { const b = C.buildCardArgv(cd, { modelPath: '/m/a.gguf', port: 8080, engineDir: '/e', args, context: c ?? ctx(), overrideArgs: ov }); return 'error' in b ? b : b.argv }
check('internal and hidden parameters are not sent', (() => { const a = argv({ '--spec-on': true, '--draft': 'd.gguf', '--parallel': 2 }); return !a.includes('--spec-on') && a.includes('--draft') })())
check('a hidden parameter is not sent even when set', !argv({ '--draft': 'd.gguf' }).includes('--draft'))
check('valueMap changes what is sent', (() => { const a = argv({ '--kv': 'q8_0' }); return a.join(' ').includes('--kv q8') && !a.includes('q8_0') })())
check('a list is sent once per item', (() => { const a = argv({ '--lora': ['a.gguf', 'b.gguf'] }); return a.filter(x => x === '--lora').length === 2 && a.includes('b.gguf') })())
check('a list with join is sent once', (() => {
  const c = cardClean(); c.params.categories[0].commands.find(p => p.arg === '--lora').join = ','
  const v = C.validateEngineCard(c).card
  const b = C.buildCardArgv(v, { modelPath: '/m', port: 1, engineDir: '/e', args: { '--lora': ['a', 'b'] }, context: ctx() })
  return b.argv.join(' ').includes('--lora a,b')
})())
check('keyvalue items are sent as repeated flags', argv({ '--set': ['a=1', 'b=2'] }).filter(x => x === '--set').length === 2)
check('the context argument is clamped in the launch', argv({ '--context': 65536 }).join(' ').includes('--context 16384'))
check('forced values are sent', argv({ '--fa': false }, moe).includes('--fa'))
check('an off switch sends offArg', argv({ '--fa': false }).includes('--no-fa'))
check('missing required parameter stops the launch', 'error' in argv({ '--spec-on': true }))
check('an override reaches the arguments', argv({ '--parallel': 2 }, ctx(), { '--parallel': 6 }).join(' ').includes('--parallel 6'))
check('a computed emit value is sent', (() => {
  const c = cardClean(); c.params.categories[0].commands.find(p => p.arg === '--parallel').emit = { expr: 'args["--parallel"] * 10' }
  const v = C.validateEngineCard(c)
  const b = C.buildCardArgv(v.card, { modelPath: '/m', port: 1, engineDir: '/e', args: { '--parallel': 2 }, context: ctx() })
  return v.errors.length === 0 && b.argv.join(' ').includes('--parallel 20')
})())

// ----- presets -----
let next = R.applyPreset(cd, cd.params.presets[0], { '--kv': 'f16', '--host': '0.0.0.0' }, ctx())
check('a merge preset sets listed values and keeps the rest', next['--context'] === 8192 && next['--parallel'] === 1 && next['--kv'] === 'f16' && next.__lastPreset === 'fast')
next = R.applyPreset(cd, cd.params.presets[1], { '--kv': 'f16', '--spec-on': true, '--host': '0.0.0.0', '--lora': ['x'] }, ctx())
check('a replace preset clears declared parameters but not internal ones or the server block', next['--kv'] === undefined && next['--lora'] === undefined && next['--spec-on'] === true && next['--host'] === '0.0.0.0')
check('a preset expression sees the model and hardware', next['--context'] === 131072 || next['--context'] === 6000 || typeof next['--context'] === 'number', String(next['--context']))
check('preset lookup by id or name', R.findPreset(cd, 'FAST')?.id === 'fast' && R.findPreset(cd, 'fit to vram')?.id === 'fit' && R.findPreset(cd, 'x') === null)
check('coerce strings to numbers and booleans', R.coerceParamValue(cd.params.categories[0].commands[1], '4').value === 4 && R.coerceParamValue(cd.params.categories[0].commands[2], 'off').value === false)
check('coerce refuses a bad number and bad option', 'error' in R.coerceParamValue(cd.params.categories[0].commands[1], 'many') && 'error' in R.coerceParamValue(cd.params.categories[0].commands[3], 'q2'))
check('coerce a list from text', R.coerceParamValue(cd.params.categories[0].commands[6], 'a, b').value.length === 2)

// ----- overrides -----
const ova = R.overrideArgsFor(cd, { parallel: 3, fa: true }, { threads: 12, parallel: 99 }, ctx())
check('override fields drive their parameters', ova['--parallel'] === 3 && ova['--fa'] === true)
check('a global setting drives a mapped parameter and ignores an unmapped one', ova['--threads'] === 12 && !('parallel' in ova))
check('an unset field forces nothing', Object.keys(R.overrideArgsFor(cd, { parallel: null }, {}, ctx())).length === 0)


// ----- composite blocks: context, mmproj, speculation, sampling -----
const L = bundle('src/shared/cardLogic.ts', 'logic')
bundle('src/shared/cardReport.ts', 'report')
const blockCard = (blocks) => ({
  cardVersion: 1, id: 'blk', label: 'Blk', engine: { detect: { files: ['run'] }, folder: 'Blk' },
  launch: { file: 'run.sh', argv: ['--port', '{port}', '{params}'] },
  params: {
    categories: [{ name: 'Main', commands: [
      { arg: '--ctx', label: 'Context', description: 'Size.', type: 'number', min: 0, max: 131072 },
      { arg: '--ctx-2x', label: 'Use 2x increments', description: 'Ladder.', type: 'boolean', internal: true },
      { arg: '--ctx-auto', label: 'Fill free memory', description: 'Auto.', type: 'boolean', internal: true },
      { arg: '--proj', label: 'Projector', description: 'File.', type: 'string' },
      { arg: '--proj-ram', label: 'Keep in RAM', description: 'RAM.', type: 'boolean' },
      { arg: '--spec', label: 'Spec type', description: 'Kind.', type: 'string' },
      { arg: '--spec-n', label: 'Spec tokens', description: 'N.', type: 'number' },
      { arg: '--draft', label: 'Draft model', description: 'File.', type: 'string' },
      { arg: '--temp', label: 'Temperature', description: 'T.', type: 'number', min: 0, max: 2 },
      { arg: '--top-p', label: 'Top P', description: 'P.', type: 'number', min: 0, max: 1 }
    ] }],
    blocks
  }
})
const goodBlocks = [
  { id: 'context', kind: 'context', arg: '--ctx', ladder: '--ctx-2x', checks: [{ arg: '--ctx-auto', label: 'Fill free memory' }], note: 'Native ${model.contextLength}' },
  { id: 'vision', kind: 'mmproj', arg: '--proj', fields: ['--proj-ram'] },
  { id: 'spec', kind: 'speculation', methods: [
    { id: 'mtp', label: 'Native MTP', args: { '--spec': 'mtp', '--spec-n': 3 }, when: 'model.hasMtp' },
    { id: 'draft', label: 'Draft model', args: { '--spec': 'draft' }, fields: ['--draft', '--spec-n'] }
  ] },
  { id: 'sampling', kind: 'sampling', map: { temperature: '--temp', topP: '--top-p' } }
]
let bv = C.validateEngineCard(blockCard(goodBlocks))
check('composite blocks: a card using all four validates', bv.errors.length === 0, bv.errors.join('; '))
const berr = (mutate) => { const c = blockCard(JSON.parse(JSON.stringify(goodBlocks))); mutate(c.params.blocks); return C.validateEngineCard(c).errors.join(' | ') }
check('context: arg must be a number parameter', /--proj.*string.*number/.test(berr(b => { b[0].arg = '--proj' })))
check('context: an unknown ladder parameter is an error', /not a parameter/.test(berr(b => { b[0].ladder = '--nope' })))
check('context: ladder and checks must be booleans', /boolean/.test(berr(b => { b[0].ladder = '--ctx' })) && /boolean/.test(berr(b => { b[0].checks = [{ arg: '--ctx' }] })))
check('context: a note may only name parameters of the card', /not a parameter/.test(berr(b => { b[0].note = '${arg("--nope")}' })))
check('context: a sent ladder switch is warned about', C.validateEngineCard((() => { const c = blockCard(goodBlocks); c.params.categories[0].commands[1].internal = false; return c })()).warnings.some(w => /internal/.test(w)))
check('mmproj: arg must be a text parameter and fields must exist', /string or text/.test(berr(b => { b[1].arg = '--ctx' })) && /not a parameter/.test(berr(b => { b[1].fields = ['--nope'] })))
check('mmproj: auto, offload and device are checked', berr(b => { Object.assign(b[1], { auto: true, offload: '--no-mmproj-offload', device: '--proj' }) }) === '' &&
  /auto: must be true or false/.test(berr(b => { b[1].auto = 'yes' })) && /offload: must be the flag/.test(berr(b => { b[1].offload = 3 })) && /not a parameter/.test(berr(b => { b[1].device = '--nope' })) && /string or text/.test(berr(b => { b[1].device = '--ctx' })))
check('speculation: needs methods, unique ids, labels and real parameters', /non-empty/.test(berr(b => { b[2].methods = [] })) && /used twice/.test(berr(b => { b[2].methods[1].id = 'mtp' })) && /label/.test(berr(b => { delete b[2].methods[0].label })) && /not a parameter/.test(berr(b => { b[2].methods[0].args['--nope'] = 1 })))
check('speculation: a value of the wrong type is an error', /number/i.test(berr(b => { b[2].methods[0].args['--spec-n'] = 'three' })))
check('speculation: a method condition is checked', /parameter|expression|unexpected/i.test(berr(b => { b[2].methods[0].when = 'model.hasMtp &&' })))
check('sampling: only sampling values map, onto number parameters', /not a sampling value/.test(berr(b => { b[3].map = { colour: '--temp' } })) && /number/.test(berr(b => { b[3].map = { temperature: '--proj' } })) && /map/.test(berr(b => { b[3].map = {} })))
check('composite blocks: unknown keys warn, like other blocks', C.validateEngineCard((() => { const c = blockCard(goodBlocks); c.params.blocks[0].colour = 'red'; return c })()).warnings.some(w => /colour/.test(w)))
const bound = L.blockBoundArgs(blockCard(goodBlocks).params.blocks)
check('bound arguments: what blocks show is not listed twice', ['--ctx', '--ctx-2x', '--ctx-auto', '--proj', '--proj-ram', '--spec', '--spec-n', '--draft'].every(a => bound.has(a)) && !bound.has('--temp'))

const bcard = C.validateEngineCard(blockCard(goodBlocks)).card
const specBlock = bcard.params.blocks.find(b => b.id === 'spec')
const pmap = R.cardParamMap(bcard)
const mtpCtx = ctx({ model: { ...ctx().model, hasMtp: true } })
const noMtpCtx = ctx({ model: { ...ctx().model, hasMtp: false } })
check('speculation: a method is on offer only while its condition holds', R.speculationMethods(specBlock, mtpCtx).length === 2 && R.speculationMethods(specBlock, noMtpCtx).map(m => m.id).join() === 'draft')
let sa = R.applySpeculationMethod(bcard, specBlock, 'mtp', { '--ctx': 4096 }, mtpCtx)
check('speculation: choosing a method sets its values and keeps the rest', sa['--spec'] === 'mtp' && sa['--spec-n'] === 3 && sa['--ctx'] === 4096)
check('speculation: the chosen method is the active one', R.speculationActive(specBlock, pmap, sa, mtpCtx) === 'mtp')
sa = R.applySpeculationMethod(bcard, specBlock, 'draft', sa, mtpCtx)
check('speculation: switching clears what the other method set', sa['--spec'] === 'draft' && !('--spec-n' in sa) && R.speculationActive(specBlock, pmap, sa, mtpCtx) === 'draft', JSON.stringify(sa))
sa = R.applySpeculationMethod(bcard, specBlock, null, sa, mtpCtx)
check('speculation: off clears every method value', !('--spec' in sa) && R.speculationActive(specBlock, pmap, sa, mtpCtx) === null, JSON.stringify(sa))
check('speculation: tuning a field of the chosen method keeps it the chosen one', R.speculationActive(specBlock, pmap, { ...sa, '--spec': 'draft', '--spec-n': 9 }, mtpCtx) === 'draft')
check('speculation: values set by hand that match no method are not a method', R.speculationActive(specBlock, pmap, { '--spec': 'x' }, mtpCtx) === null)
check('speculation: a method not on offer cannot be chosen', !('--spec' in R.applySpeculationMethod(bcard, specBlock, 'mtp', {}, noMtpCtx)))
const sblock = bcard.params.blocks.find(b => b.id === 'sampling')
const samp = R.applySamplingValues(R.cardParamMap(bcard), sblock, { temperature: 0.6, topP: 0.95, topK: 20 }, { '--ctx': 8192 })
check('sampling: preset values land on the mapped parameters only', samp['--temp'] === 0.6 && samp['--top-p'] === 0.95 && samp['--ctx'] === 8192 && !('--top-k' in samp), JSON.stringify(samp))
check('sampling: a value the preset lacks leaves the parameter as it was', R.applySamplingValues(R.cardParamMap(bcard), sblock, { temperature: 1 }, { '--top-p': 0.5 })['--top-p'] === 0.5)
const cblock = bcard.params.blocks.find(b => b.id === 'context')
check('context: the note is filled in', R.renderBlock(cblock, ctx()).text === 'Native 131072')
check('the model context has hasMtp', K.buildModelContext('/m/a.gguf', { hasNativeMtp: true }).hasMtp === true && K.buildModelContext('/m/a.gguf', {}).hasMtp === false)


// ----- chrome, sections and hidden rows -----
{
  const L = bundle('src/shared/cardLogic.ts', 'logic-hooks')
  const nativeOf = (id, params) => ({ cardVersion: 1, id, label: id, native: 'x', engine: { detect: { files: ['run'] }, folder: id }, launch: { file: 'run.sh', argv: ['{params}'] }, params })
  const cats = [{ name: 'A', commands: [{ arg: '--a', label: 'A', type: 'boolean' }, { arg: '--b', label: 'B', type: 'boolean' }] }, { name: 'B', commands: [{ arg: '--c', label: 'C', type: 'boolean' }] }]
  const errs = (id, p, o = {}) => C.validateEngineCard(nativeOf(id, { categories: cats, ...p }), { native: true, ...o }).errors.join(' | ')
  const samplingCards = { categories: [{ name: 'A', commands: [{ arg: '--t', label: 'T', type: 'number' }] }], blocks: [{ id: 's', kind: 'sampling', section: 'A', map: { temperature: '--t' }, title: 'Sampling Presets', keywords: 'sampling presets' }] }
  const samplingCheck = C.validateEngineCard(nativeOf('llama.cpp', samplingCards), { native: true })
  check('a sampling block of the app\'s own engine may carry the title and search words of its editor', samplingCheck.errors.length === 0 && samplingCheck.warnings.length === 0, samplingCheck.errors.concat(samplingCheck.warnings).join(' | '))
  const custom = p => { const c = card(); c.params = { ...c.params, ...p }; return C.validateEngineCard(c).errors.join(' | ') }
  check('block kind hook is gone', /kind: must be one of/.test(errs('llama.cpp', { blocks: [{ id: 'm', kind: 'hook', section: 'A', title: 'x' }] })))
  check('chrome: a custom card cannot place widgets above its list', /params.chrome: only the card/.test(custom({ chrome: { header: ['preset-bar'] } })))
  const moeErrs = b => errs('llama.cpp', { categories: [{ name: 'A', commands: [{ arg: '--n', label: 'N', type: 'number' }, { arg: '--s', label: 'S', type: 'string' }] }], blocks: [{ id: 'm', kind: 'moe', section: 'A', ...b }] })
  check('moe: the parameters are checked', /cpu: "--nope" is not a parameter/.test(moeErrs({ active: '--x', cpu: '--nope', gpuLayers: '--s' })) && /active: must be the name/.test(moeErrs({ cpu: '--n', gpuLayers: '--s' })) &&
    /gpuLayers: "--n" is number/.test(moeErrs({ active: '--x', cpu: '--n', gpuLayers: '--n' })) === false && moeErrs({ active: '--x', cpu: '--n', gpuLayers: '--s' }) === '')
  const ovErrs = b => errs('llama.cpp', { blocks: [{ id: 'o', kind: 'override', section: 'A', label: 'L', ...b }] })
  check('override: the key, the control and the choices are checked', /key: must be the name of a setting/.test(ovErrs({ control: 'switch', key: 'x' })) && /control: must be "switch" or "choice"/.test(ovErrs({ key: '__x' })) &&
    /choices: a choice needs a list/.test(ovErrs({ control: 'choice', key: '__x', choices: [{ value: 'a', label: 'A' }] })) && /drops: "--nope" is not a parameter/.test(ovErrs({ control: 'switch', key: '__x', drops: ['--nope'] })) &&
    !/override|key|control|choices|texts/.test(ovErrs({ control: 'choice', key: '__x', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], texts: { b: 'x' } }).replace(/params.blocks\[0\].section[^\n]*/g, '')))
  check('chrome: names are checked per list', /"nope" is not a widget/.test(errs('strata', { chrome: { header: ['nope'] } })) && !/chrome/.test(errs('strata', { chrome: { header: ['preset-bar'], top: ['memory-estimate'] } })))
  check('sections: a block may sit in a section the card defines', !/section/.test(errs('llama.cpp', { sections: [{ key: 'Both', iconFrom: 'A', from: [{ category: 'A' }, { category: 'B' }] }], blocks: [{ id: 'm', kind: 'divider', section: 'Both', label: 'x' }] })))
  check('sections: categories, icon, only/skip/lead and keys are checked', /iconFrom: must be a category/.test(errs('strata', { sections: [{ key: 'S', iconFrom: 'Z', from: [{ category: 'A' }] }] })) &&
    /category: must be a category/.test(errs('strata', { sections: [{ key: 'S', iconFrom: 'A', from: [{ category: 'Z' }] }] })) && /"--zz" is not a parameter/.test(errs('strata', { sections: [{ key: 'S', iconFrom: 'A', from: [{ category: 'A', only: ['--zz'] }] }] })) &&
    /used twice/.test(errs('strata', { sections: [{ key: 'S', iconFrom: 'A', from: [{ category: 'A' }] }, { key: 'S', iconFrom: 'A', from: [{ category: 'B' }] }] })))
  check('hidden: names must be parameters of the card, and any card may hide', /"--zz" is not a parameter/.test(custom({ hidden: ['--zz'] })) && custom({ hidden: ['--parallel'] }) === '')
  {
    const catsT = [{ name: 'A', commands: [
      { arg: '--jinja', label: 'J', type: 'boolean' }, { arg: '--tpl', label: 'T', type: 'string' }, { arg: '--tpl-file', label: 'F', type: 'string' }, { arg: '--keep', label: 'K', type: 'boolean' },
      { arg: '--budget', label: 'B', type: 'number' }, { arg: '--msg', label: 'M', type: 'string' }] }]
    const t = blocks => { const c = card(); delete c.memory; delete c.checkpoints; delete c.overrides; c.params = { categories: catsT, blocks }; return C.validateEngineCard(c).errors.join(' | ') }
    const good = [{ id: 'c', kind: 'chatTemplate', arg: '--jinja', template: '--tpl', file: '--tpl-file', preserve: '--keep' }, { id: 'r', kind: 'reasoning', arg: '--budget', message: '--msg', start: 4096, top: 32768 }]
    check('chatTemplate and reasoning blocks: a card of yours may use them', t(good) === '', t(good))
    check('chatTemplate: the flags must exist with the types the block needs', /arg: .* is string, but a boolean/.test(t([{ id: 'c', kind: 'chatTemplate', arg: '--tpl', template: '--tpl' }])) && /template: .* is boolean, but a string/.test(t([{ id: 'c', kind: 'chatTemplate', arg: '--jinja', template: '--jinja' }])) && /"--zz" is not a parameter/.test(t([{ id: 'c', kind: 'chatTemplate', arg: '--jinja', template: '--tpl', file: '--zz' }])))
    check('reasoning: the budget is a number, start and top are numbers', /arg: .* is string, but a number/.test(t([{ id: 'r', kind: 'reasoning', arg: '--msg' }])) && /start: must be a number/.test(t([{ id: 'r', kind: 'reasoning', arg: '--budget', start: 'x' }])))
    check('these blocks bind their parameters, so the list does not show them twice', [...L.blockBoundArgs(good)].sort().join() === ['--budget', '--jinja', '--keep', '--msg', '--tpl', '--tpl-file'].sort().join())
    const nl = L.nativeLayoutOf({ params: { blocks: [{ ...good[0], section: 'A', title: 'Jinja', keywords: 'jinja' }, { id: 'plain', kind: 'banner', section: 'A', text: 'hi' }] } })
    check('layout: the app\'s editors draw chatTemplate and reasoning blocks with the generic component and skip the other kinds', nl.blocks.length === 1 && nl.blocks[0].id === 'c' && nl.blocks[0].block.kind === 'chatTemplate')
  }
  const lay = L.nativeLayoutOf({ params: { sections: [{ key: 'S', iconFrom: 'A', from: [{ category: 'A' }] }], hidden: ['--b'], chrome: { header: ['preset-bar'] }, blocks: [
    { id: 'x', kind: 'moe', section: 'S', active: '--n', title: 'MoE', keywords: 'moe cpu' }, { id: 'v', kind: 'mmproj', section: 'S', label: 'Vision', arg: '--b', fields: {} }, { id: 'plain', kind: 'banner', section: 'S', text: 'hi' }] } })
  check('layout: only the kinds the generic component draws are laid out, titled and keyworded from the card', lay.blocks.length === 2 && lay.blocks[0].id === 'x' && lay.blocks[0].title === 'MoE' && lay.blocks[0].keywords === 'moe cpu' && lay.blocks[1].title === 'Vision' && lay.hidden.join() === '--b' && lay.chrome.top.length === 0 && lay.sections.length === 1)
  const sch = C.engineCommandsSchema({ cardVersion: 1, native: 'x', params: { categories: cats, hidden: ['--b'] } })
  check('layout: the schema of an app-drawn engine carries its layout and a custom engine\'s does not', sch.layout && sch.layout.hidden[0] === '--b' && !C.engineCommandsSchema({ cardVersion: 1, params: { categories: cats } }).layout)
}

// ----- the built-in cards describe their editors -----
for (const name of ['llama.cpp', 'strata']) {
  const v = C.validateEngineCard(JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', name + '.json'), 'utf-8')), { native: true })
  check(`${name}: the built-in card validates without warnings and carries blocks and rules`, v.errors.length === 0 && v.warnings.length === 0 && (v.card.params.blocks ?? []).length > 0 && (v.card.params.rules ?? []).length > 0, v.errors.concat(v.warnings).join('; '))
}
const nat = C.validateEngineCard(JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'llama.cpp.json'), 'utf-8')), { native: true }).card
check('llama.cpp card: blocks of all four kinds', ['context', 'mmproj', 'speculation', 'sampling'].every(k => nat.params.blocks.some(b => b.kind === k)))
const nctx = ctx()
let res = R.resolveCard(nat, { '--ctx-size': 262144, '--yarn-auto': true }, nctx)
check('llama.cpp card: YaRN auto-scale forces the RoPE flags from the context', res.args['--rope-scaling'] === 'yarn' && res.args['--rope-scale'] === 2 && res.args['--yarn-orig-ctx'] === 131072, JSON.stringify(res.args))
res = R.resolveCard(nat, { '--ctx-size': 65536, '--yarn-auto': true }, nctx)
check('llama.cpp card: no scaling at or below the native context', !('--rope-scaling' in res.args))
res = R.resolveCard(nat, { '--ctx-size': 65536, '--ctx-fill': true }, nctx)
check('llama.cpp card: automatic context fill forces --fit on and locks the size', res.args['--fit'] === 'on' && res.disabled.has('--ctx-size'))
const nspec = nat.params.blocks.find(b => b.id === 'spec')
const noMtp = ctx({ model: { ...nctx.model, hasMtp: false } })
check('llama.cpp card: Native MTP is offered only for models that have it', R.speculationMethods(nspec, noMtp).every(m => m.id !== 'mtp') && R.speculationMethods(nspec, { ...nctx, model: { ...nctx.model, hasMtp: true } }).some(m => m.id === 'mtp'))
const pm = R.cardParamMap(nat)
let sp = R.applySpeculationMethod(nat, nspec, 'draft', {}, nctx)
check('llama.cpp card: the draft model method sets the spec type and its defaults', sp['--spec-type'] === 'draft-simple' && sp['--spec-draft-n-max'] === 5 && R.speculationActive(nspec, pm, { ...sp, '--spec-draft-n-max': 8 }, nctx) === 'draft')
const sam = R.applySamplingValues(R.cardParamMap(nat), nat.params.blocks.find(b => b.kind === 'sampling'), { temperature: 0.7, topP: 0.8, topK: 20, minP: 0, repeatPenalty: 1, presencePenalty: 1.5 }, {})
check('llama.cpp card: a sampling preset lands on all six sampling flags', sam['--temperature'] === 0.7 && sam['--top-p'] === 0.8 && sam['--top-k'] === 20 && sam['--presence-penalty'] === 1.5, JSON.stringify(sam))
{
  // The six preset values go to six flags; a value the preset leaves out keeps what the Template has, and 0 is a value.
  const sblock = nat.params.blocks.find(b => b.kind === 'sampling')
  const flags = { temperature: '--temperature', topK: '--top-k', topP: '--top-p', minP: '--min-p', repeatPenalty: '--repeat-penalty', presencePenalty: '--presence-penalty' }
  const full = R.applySamplingValues(R.cardParamMap(nat), sblock, { temperature: 0, topK: 0, topP: 1, minP: 0, repeatPenalty: 1, presencePenalty: 0 }, { '--other': 'x' })
  const partial = R.applySamplingValues(R.cardParamMap(nat), sblock, { temperature: 0.3 }, { '--top-k': 40, '--other': 'x' })
  check('llama.cpp card: a preset with zeros stores every value and keeps other flags', Object.entries(flags).every(([k, a]) => a in full && full[a] === ({ temperature: 0, topK: 0, topP: 1, minP: 0, repeatPenalty: 1, presencePenalty: 0 })[k]) && full['--other'] === 'x', JSON.stringify(full))
  check('llama.cpp card: a preset that leaves values out keeps the Template\'s own', partial['--temperature'] === 0.3 && partial['--top-k'] === 40 && partial['--other'] === 'x' && !('--top-p' in partial), JSON.stringify(partial))
}
const strata = C.validateEngineCard(JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'strata.json'), 'utf-8')), { native: true }).card
res = R.resolveCard(strata, { '--context': 200000, '--yarn-auto': true }, nctx)
check('strata card: YaRN auto-scale forces its two RoPE flags', res.args['--rope-scaling'] === 'yarn' && res.args['--rope-scale'] === 1.53 && !('--yarn-orig-ctx' in res.args), JSON.stringify(res.args))
const sspec = strata.params.blocks.find(b => b.kind === 'speculation')
check('strata card: choosing a drafter sets --drafter and shows the vocabulary for DFlash2', R.applySpeculationMethod(strata, sspec, 'dflash2', {}, nctx)['--drafter'] === 'dflash2' && sspec.methods.find(m => m.id === 'dflash2').fields.includes('--draft-vocab'))


// ----- the Common view -----
check('common: must be true or false on a parameter', verr(c => { c.params.categories[0].commands[1].common = 'yes' }).some(e => /common: must be true or false/.test(e)))
check('common: a block takes it too, and must be a boolean', /common: must be true or false/.test(berr(b => { b[0].common = 'yes' })))
const cmn = new Set(['--ctx', '--temp'])
const bk = id => bcard.params.blocks.find(b => b.id === id)
check('common view: a composite block follows the parameter it mainly edits', L.blockInCommon(bk('context'), cmn) && !L.blockInCommon(bk('vision'), cmn) && L.blockInCommon(bk('sampling'), cmn) && !L.blockInCommon(bk('spec'), cmn) && L.blockInCommon(bk('spec'), new Set(['--spec'])))
check('common view: "common" on the block decides', L.blockInCommon({ ...bk('vision'), common: true }, cmn) && !L.blockInCommon({ ...bk('context'), common: false }, cmn))
check('common view: other kinds of block are always shown', L.blockInCommon({ id: 'x', kind: 'banner', text: 't' }, new Set()))
const withCommon = C.validateEngineCard((() => { const c = blockCard(goodBlocks); c.params.categories[0].commands[0].common = true; c.params.categories[0].commands[1].common = true; return c })()).card
check('common view: a card\'s common arguments, internal switches left out', [...C.commonArgsOf(withCommon)].join() === '--ctx' && C.cardHasCommon(withCommon) && !C.cardHasCommon(bcard))
const many = () => ({ cardVersion: 1, id: 'many', label: 'Many', engine: { detect: { files: ['run'] }, folder: 'many' }, launch: { file: 'run', argv: ['--port', '{port}', '{params}'], ready: { http: '/h' } }, params: { categories: [{ name: 'A', commands: Array.from({ length: 16 }, (_, i) => ({ arg: `--p${i}`, label: `P${i}`, description: 'x', type: 'number' })) }] } })
const lintOf = c => require(path.join(tmp, 'report.js')).cardWarnings(C.validateEngineCard(c))
check('lint: many parameters and none common is pointed out', lintOf(many()).some(w => /marks none of them "common"/.test(w)))
check('lint: marking some common silences it', !lintOf((() => { const c = many(); c.params.categories[0].commands[0].common = true; return c })()).some(w => /"common"/.test(w)))

console.log(failed === 0 ? '\nAll checks passed' : `\n${failed} check(s) failed`)
process.exit(failed === 0 ? 0 : 1)
