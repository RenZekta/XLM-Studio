// Verifies the Ares card: it loads, its memory limits are sent in GB with the G, its presets
// and its blocks cover the rows the way the llama.cpp card's editor does.
//
//   node scripts/ares-card-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ares-card-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const C = bundle('src/shared/engineCard.ts', 'card')
const K = bundle('src/shared/cardContext.ts', 'ctx')
const R = bundle('src/shared/cardRules.ts', 'rules')
const L = bundle('src/shared/cardLogic.ts', 'logic')

const raw = JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards/ares.json'), 'utf8'))
const v = C.validateEngineCard(raw)
check('the Ares card is valid', v.errors.length === 0, v.errors.join('; '))
const card = v.card
check('the Ares card names both GPU toolchains and the CUDA 13 minimum', JSON.stringify(card.engine.sdk) === JSON.stringify(['cuda', 'rocm']) && card.engine.sdkMin.cuda === '13.0')
const ctx = () => ({
  ...K.emptyCardContext('linux'),
  system: { ...K.emptyCardContext('linux').system, vram: { totalMB: 24576, freeMB: 20000, gpus: [] }, ram: { totalMB: 65536, freeMB: 40000 } },
  model: { path: '/m/a.gguf', fileName: 'a.gguf', sizeMB: 4000, arch: 'qwen35', contextLength: 262144, layers: 64, expertCount: 0, expertUsedCount: null, hiddenSize: 4096, headCount: 32, kvHeads: 8, isMoe: false }
})
const tokens = (args, over) => { const c = ctx(); if (over) c.model = { ...c.model, ...over }; return R.cardParamTokens(card, R.resolveCard(card, args, c), c) }
const moe = { isMoe: true, expertCount: 256, expertUsedCount: 8 }

// ----- memory limits -----
let t = tokens({ '--vram': 10, '--ram': 26 })
check('a VRAM slider value is sent with the G', t.join(' ') === '--vram 10G --ram 26G', t.join(' '))
t = tokens({ '--vram': '10G', '--ram': '512M' })
check('a value that already has a unit is sent as typed', t.join(' ') === '--vram 10G --ram 512M', t.join(' '))
t = tokens({ '--vram': '0:10G,1:11G' })
check('a per-device VRAM list is sent as typed', t.join(' ') === '--vram 0:10G,1:11G', t.join(' '))
check('no limit sends nothing', tokens({}).length === 0)
for (const a of ['--vram', '--ram']) {
  const p = R.cardParamMap(card).get(a)
  check(`${a} is a slider that ends at the machine's memory`, p.type === 'number' && p.widget === 'slider' && /system\./.test(p.exprs.max))
}

// ----- layout -----
const names = card.params.categories.map(c => c.name)
check('the categories follow the llama.cpp order', names.join() === 'Model,Context Window,GPU,Performance,Prompt Cache,Sampling,Server,Logging', names.join())
const kinds = card.params.blocks.map(b => b.kind).sort().join()
check('the card uses the shared blocks', kinds === 'context,mmproj,override,reasoning,sampling,speculation', kinds)
const bound = L.blockBoundArgs(card.params.blocks)
for (const a of ['--drafters', '--draft-vocab', '--mmproj', '--mmproj-weights', '--image-max-tokens', '--context', '--reasoning-budget-tokens', '--reasoning-budget-message', '--ctx-2x'])
  check(`${a} is drawn by a block, not listed twice`, bound.has(a))
check('the sampling rows have sliders', ['--temperature', '--top-k', '--top-p', '--min-p'].every(a => R.cardParamMap(card).get(a).widget === 'slider'))
const all = card.params.categories.flatMap(c => c.commands)
check('the card uses only the widgets the llama.cpp and Strata cards use', all.every(c => !c.widget || c.widget === 'slider' || c.widget === 'keyvalue'), all.filter(c => c.widget && c.widget !== 'slider').map(c => c.arg + ':' + c.widget).join())
const lower = w => ['to', 'of', 'and', 'for', 'in', 'on', 'the', 'a'].includes(w)
check('every label is Title Case like the other cards', all.filter(c => !c.internal).every(c => c.label.split(' ').every(w => !/^[a-z]/.test(w) || lower(w))), all.filter(c => !c.internal && !c.label.split(' ').every(w => !/^[a-z]/.test(w) || lower(w))).map(c => c.label).join())
check('a short flag is a short, not an alias', all.every(c => !(c.aliases || []).some(a => /^-[^-]/.test(a))))
check('a path is a text box with a path placeholder', ['--chat-template-file', '--api-key-file', '--log-file', '--models-dir', '--cache'].every(a => /^\/path\/to\//.test(R.cardParamMap(card).get(a).placeholder)))
check('the new Ares options are listed', ['--ngram-table', '--max-request-context'].every(a => R.cardParamMap(card).has(a)))

// ----- presets -----
const presets = card.params.presets
check('the presets are FULL AUTO and Quick', presets.map(p => p.role).join() === 'auto,quick', presets.map(p => p.role).join())
const apply = (p, args) => R.applyPreset(card, presets.find(x => x.id === p), args, ctx())
const withModel = (over, engine) => { const c = ctx(); c.model = { ...c.model, ...over }; c.overrides = { ...c.overrides, engine: engine || {} }; return c }
const quick = c => R.applyPreset(card, presets.find(x => x.id === 'quick'), {}, c)
let a = quick(ctx())
check('Quick gives a dense model 32768 and the q8 KV cache', a['--context'] === 32768 && a['--kv'] === 'q8', JSON.stringify(a))
check('Quick caps a dense model at its own context where that is shorter', quick(withModel({ contextLength: 8192 }))['--context'] === 8192)
a = R.applyPreset(card, presets.find(x => x.id === 'quick'), { '--context': 65536 }, ctx())
check('Quick keeps a context the user already chose', a['--context'] === 65536, JSON.stringify(a))
a = apply('auto', { '--context': 65536, '--vram': 10, '--temperature': 0.7, '--reasoning': 'on' })
check('FULL AUTO clears placement and keeps sampling and server rows', a['--context'] === undefined && a['--vram'] === undefined && a['--temperature'] === 0.7 && a['--reasoning'] === 'on', JSON.stringify(a))

// ----- expert pruning -----
check('expert pruning sends the rule and the rank', tokens({ '--expert-prune': 8 }, moe).join(' ') === '--expert-prune similar:8' && tokens({ '--expert-prune': 4, '--expert-prune-rule': 'router' }, moe).join(' ') === '--expert-prune router:4')
check('expert pruning at 0 sends nothing, and a typed RULE:RANK goes through', tokens({ '--expert-prune': 0 }, moe).length === 0 && tokens({ '--expert-prune': 'skip:3' }, moe).join(' ') === '--expert-prune skip:3')
check('the options of a mixture of experts are hidden for a dense model', tokens({ '--expert-prune': 8, '--mtp-window': 'on' }).length === 0)
check('the cache sizes are sent with the G', tokens({ '--cache-size': 64, '--cache-write-budget': 20 }).join(' ') === '--cache-size 64G --cache-write-budget 20G', tokens({ '--cache-size': 64, '--cache-write-budget': 20 }).join(' '))
check('Ares automatic disk checkpoints use a folder and size', (() => {
  const args = R.automaticCheckpointArgs(card, {}, { checkpointDir: '/checkpoints', checkpointName: 'model-template' })
  return card.checkpoints.enable.directory === true && args['--cache'] === '/checkpoints/model-template.cache' && args['--cache-size'] === 32
})())
check('Ares checkpoint saving uses the shared override block', card.params.blocks.some(b => b.kind === 'override' && b.key === '__checkpointMode'))
check('the options Ares added are listed', ['--keys', '--mtp-window', '--draft-device', '--cache-write-budget'].every(a => R.cardParamMap(card).has(a)))
check('the context block shows no note, like the other editors', !card.params.blocks.find(b => b.kind === 'context').note)

// ----- speculation -----
const spec = card.params.blocks.find(b => b.kind === 'speculation')
check('the speculation block says what nothing chosen means, in one short line', spec.offLabel === 'Automatic' && /MTP block/.test(spec.offDescription) && /DFlash is never picked by itself/.test(spec.offDescription) && spec.offDescription.length <= 120, String(spec.offDescription.length))
const drafters = card.params.categories.flatMap(c => c.commands).find(c => c.arg === '--drafters')
check('the Drafters default is one rule, not a list of model names (Ares issue 408), and stays short', /by name or by file/.test(drafters.description) && !/none for Flash-Next and Qwen4-35B-A3B files/.test(drafters.description) && /file path in the list/.test(drafters.description) && drafters.description.length <= 400, String(drafters.description.length))
const both = spec.methods.find(m => m.id === 'both')
check('the combined method sends both drafters', tokens(both.args).join(' ') === '--drafters mtp,dflash')

// ----- drafter files -----
const choose = (id, args) => R.applySpeculationMethod(card, spec, id, args, ctx())
const active = args => R.speculationActive(spec, R.cardParamMap(card), args, ctx())
const paths = { __drafter_mtp: '/m/mtp-q2_0.gguf', __drafter_dflash: '/m/dflash-a.gguf' }
let d = choose('both', paths)
check('a chosen method sends the files of its drafters', d['--drafters'] === '/m/mtp-q2_0.gguf,/m/dflash-a.gguf' && active(d) === 'both', d['--drafters'])
d = choose('dflash', d)
check('the other drafter\'s path is kept but not sent', d['--drafters'] === '/m/dflash-a.gguf' && d.__drafter_mtp === paths.__drafter_mtp && active(d) === 'dflash', d['--drafters'])
check('a file and a fetched drafter combine', choose('both', { __drafter_dflash: '/m/dflash-a.gguf' })['--drafters'] === 'mtp,/m/dflash-a.gguf')
check('a path set elsewhere is read by its name', active({ '--drafters': '/x/DFlash-b.gguf' }) === 'dflash' && active({ '--drafters': '/x/block.gguf,dflash' }) === 'both')
check('a path being typed stays with its field', R.drafterSlots(spec, { '--drafters': '/m', __drafter_dflash: '/m' }).get('dflash') === '/m')
check('a path with a comma is not sent', choose('mtp', { __drafter_mtp: '/a,b/mtp.gguf' })['--drafters'] === 'mtp')
check('Automatic and None send no file', choose(null, d)['--drafters'] === undefined && choose('none', d)['--drafters'] === 'none' && active({ '--drafters': 'none' }) === 'none')
check('the remembered paths never reach the command line', tokens(paths).length === 0)

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
