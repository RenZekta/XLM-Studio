// Verifies the llama.cpp editor's parameter sections (src/shared/paramSections.ts)
// against the real schema, and that CmdParamsEditor places every block once.
//
//   node scripts/params-sections-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'params-sections-verify-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
  return require(out)
}
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}

const P = bundle('src/shared/paramSections.ts', 'sections')
const schema = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'llama.cpp.json'), 'utf8')).params
const cats = schema.categories
const COMMON_PARAM_FLAGS = new Set(cats.flatMap(c => c.commands.filter(x => x.common).map(x => x.arg)))
const cat = name => cats.find(c => c.name === name).commands.map(c => c.arg)
const all = cats.flatMap(c => c.commands.map(p => p.arg))
const rows = secs => secs.flatMap(s => s.rows.map(r => r.arg))
const sec = (secs, key) => secs.find(s => s.key === key)
const keys = secs => secs.map(s => s.key)
const build = (query, full) => P.buildParamSections(cats, { query, full, common: COMMON_PARAM_FLAGS, sections: schema.sections, hidden: schema.hidden })
const widgetFree = a => !schema.hidden.includes(a)

// Every flag without a widget appears once, in Full and (the curated ones) in Common
const full = build('', true)
const common = build('', false)
check('Full shows every flag that has no widget, exactly once', rows(full).length === new Set(rows(full)).size && JSON.stringify([...rows(full)].sort()) === JSON.stringify(all.filter(widgetFree).sort()))
check('Common shows the curated flags that have no widget, exactly once', rows(common).length === new Set(rows(common)).size &&
  JSON.stringify([...rows(common)].sort()) === JSON.stringify(all.filter(a => widgetFree(a) && COMMON_PARAM_FLAGS.has(a)).sort()))
check('no flag with a widget of its own gets a row', !rows(full).some(a => schema.hidden.includes(a)))

// Section order
check('sections run Model, Context Window, GPU, Performance, then the rest', JSON.stringify(keys(full)) === JSON.stringify(['Model', 'Context Window', 'GPU', 'Performance', 'Sampling', 'RoPE / YaRN', 'Server', 'Logging']))
check('KV Cache and Speculative Decoding have no section of their own', !keys(full).includes('KV Cache') && !keys(full).includes('Speculative Decoding'))
check('a category the table does not know follows the known sections', JSON.stringify(keys(P.buildParamSections([...cats, { name: 'Fork Only', icon: 'Box', commands: [{ arg: '--fork-flag', label: 'Fork', type: 'boolean', description: '' }] }], { query: '', full: true, common: COMMON_PARAM_FLAGS, sections: schema.sections, hidden: schema.hidden })).slice(-2)) === JSON.stringify(['Logging', 'Fork Only']))

// Model: the speculative decoding rows follow the block, then the model rows
const specRows = cat('Speculative Decoding').filter(widgetFree)
const modelRows = cat('Model').filter(a => widgetFree(a) && a !== '--ctx-size')
check('Model has the speculative decoding rows first, then its own, without the context size', JSON.stringify(sec(full, 'Model').rows.map(r => r.arg)) === JSON.stringify([...specRows, ...modelRows]))

// Context Window: the KV cache entries; the context size row is the generic context block's, after the two override widgets
check('Context Window has the KV cache entries, the context size being drawn by its block', JSON.stringify(sec(full, 'Context Window').rows.map(r => r.arg)) === JSON.stringify(cat('KV Cache')) &&
  JSON.stringify(sec(common, 'Context Window').rows.map(r => r.arg)) === JSON.stringify(cat('KV Cache').filter(a => COMMON_PARAM_FLAGS.has(a))) && schema.hidden.includes('--ctx-size') &&
  schema.blocks.filter(b => b.section === 'Context Window').map(b => b.id).join() === 'context,auto-fill,ctx-size' && schema.blocks.find(b => b.id === 'ctx-size').auto === true)

// GPU leads with its layers
check('GPU leads with GPU layers', sec(full, 'GPU').rows[0].arg === '--gpu-layers' && sec(common, 'GPU').rows[0].arg === '--gpu-layers')

// Performance order
const perf = sec(full, 'Performance').rows.map(r => r.arg)
const lead = ['--load-mode', '--threads', '--threads-batch', '--batch-size', '--ubatch-size', '--parallel', '--kv-unified', '--flash-attn']
check('Performance starts with Model Load Mode, above CPU Threads', perf[0] === '--load-mode' && perf[1] === '--threads')
check('Micro-Batch Size sits right under Batch Size', perf.indexOf('--ubatch-size') === perf.indexOf('--batch-size') + 1)
check('Unified KV Cache sits right under Parallel Sequences, and Flash Attention under it', perf.indexOf('--kv-unified') === perf.indexOf('--parallel') + 1 && perf.indexOf('--flash-attn') === perf.indexOf('--kv-unified') + 1)
check('the rest of Performance keeps the schema order, and nothing is lost', JSON.stringify(perf) === JSON.stringify([...lead, ...cat('Performance').filter(a => !lead.includes(a))]))
check('Common keeps the same relative order in Performance', JSON.stringify(sec(common, 'Performance').rows.map(r => r.arg)) === JSON.stringify(perf.filter(a => COMMON_PARAM_FLAGS.has(a))))

// Search spans every section, whatever the view, and never returns a flag that only has a widget
check('search ignores the Common/Full view and finds a Full-only flag', JSON.stringify(rows(build('flash', false))) === '["--flash-attn"]' && rows(build('numa', false)).join() === '--numa')
check('search does not return the context size row, which only its block draws', rows(build('ctx-size', true)).length === 0)
check('search finds KV cache entries under Context Window', sec(build('KV Cache Type', true), 'Context Window').rows.map(r => r.arg).join() === '--cache-type-k,--cache-type-v')
check('search by label and by short flag work', rows(build('Flash Attention', true)).includes('--flash-attn') && rows(build('-ngl', true)).includes('--gpu-layers'))
check('a flag that only has a widget gives no row', rows(build('mmproj', true)).join() === '--mmproj-url' && rows(build('spec-type', true)).length === 0)
check('search is case-insensitive and ignores surrounding spaces', JSON.stringify(rows(build('  FLASH ', true))) === '["--flash-attn"]')
check('a search with no match leaves every section without rows', rows(build('zzzz-no-such-flag', true)).length === 0)

// The component places every block once, search right under the memory control
const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'components', 'CmdParamsEditor.tsx'), 'utf8')
const count = needle => src.split(needle).length - 1
const blockCalls = []
check('each block is defined once and placed in exactly one section', blockCalls.every(n => count(`const ${n} = `) === 1 && count(`${n}()`) === 1), blockCalls.filter(n => count(`${n}()`) !== 1).join(' '))
check('Custom Arguments is placed once and the editor draws no sampling presets of its own', count('<CustomArgsEditor') === 1 && count('<SamplingPresets') === 0)

// The card places the widgets; the component supplies each one by name, once
const H = bundle('src/shared/cardLogic.ts', 'logic')
const mine = H.NATIVE_HOOKS['llama.cpp']
const drawn = schema.blocks.filter(b => H.NATIVE_GENERIC_KINDS.includes(b.kind))
const slotNames = (from, to) => [...src.slice(src.indexOf(from), src.indexOf(to)).matchAll(/^ {4}'([a-z-]+)': /gm)].map(m => m[1])
const headerSlots = slotNames('const headerSlots', 'const topSlots')
const topSlots = slotNames('const topSlots', 'const slotsOf')
check('no block of the card names a widget of the editor, and the editor keeps no slots for blocks', schema.blocks.every(b => !('hook' in b)) && count('blockSlots') === 0)
check('the widgets above the list are the ones the editor has, each once', headerSlots.slice().sort().join() === mine.header.slice().sort().join() && topSlots.slice().sort().join() === mine.top.slice().sort().join() &&
  JSON.stringify(schema.chrome.header) === JSON.stringify(['preset-bar', 'view-toggle', 'locked-note', 'cpu-info', 'model-info', 'vram-budget']))
check('Search parameters comes right after the memory control, as the card lists them', JSON.stringify(schema.chrome.top) === JSON.stringify(['memory-control', 'search']) && count('<ParamSearchBox') === 1 &&
  src.indexOf('slotsOf(cardLayout?.chrome.top, topSlots)') < src.indexOf('<LayoutSections'))
const idIn0 = (id, section) => schema.blocks.some(b => b.id === id && b.section === section)
const atId = id => schema.blocks.findIndex(b => b.id === id)
check('the Speculative Decoding block follows the multimodal projector under Model', idIn0('mmproj', 'Model') && idIn0('spec', 'Model') && atId('mmproj') < atId('spec'))
check('the Context blocks are under Context Window, MoE under GPU', idIn0('context', 'Context Window') && idIn0('auto-fill', 'Context Window') && idIn0('moe', 'GPU'))
const idIn = (id, section) => schema.blocks.some(b => b.id === id && b.section === section)
check('the generic server, base URL, checkpoint, chat template and reasoning blocks are under Server', ['server', 'base-url', 'checkpoint'].every(i => idIn0(i, 'Server')) && idIn0('jinja', 'Server') && idIn0('reasoning', 'Server'))
check('the multimodal projector is drawn by the generic component, with the app\'s own handling switched on', (b => b && b.kind === 'mmproj' && b.auto === true && b.offload === '--no-mmproj-offload' && b.device === '--mmproj-device')(schema.blocks.find(b => b.id === 'mmproj')) && count('renderMmprojWidget') === 0)
check('the speculative decoding block is drawn by the generic component, with the app\'s own handling switched on', (b => b && b.kind === 'speculation' && b.auto === true && b.title && b.keywords)(schema.blocks.find(b => b.id === 'spec')) && count('renderSpecWidget') === 0)
check('the chat template and reasoning blocks are drawn by the generic components, not by a widget of the editor', schema.blocks.filter(b => b.id === 'jinja' || b.id === 'reasoning').length === 2 && schema.blocks.filter(b => b.id === 'jinja' || b.id === 'reasoning').every(b => ['chatTemplate', 'reasoning'].includes(b.kind)) && count('renderJinja') === 0 && count('renderReasoning') === 0 && count('renderGenericBlock(b.block)') === 1)
check('the sampling presets are drawn by the generic component, in the Sampling section, under the id saved layouts use', (b => b && b.kind === 'sampling' && b.section === 'Sampling')(schema.blocks.find(b => b.id === 'sampling-presets')))
check('every block the editor draws has the title and the search words it is listed by', drawn.every(b => b.title && b.keywords && b.keywords === b.keywords.toLowerCase()) && schema.blocks.find(b => b.id === 'spec').keywords.includes('dflash'))
check('every block of the card is in a section the card has', schema.blocks.every(b => !b.section || schema.sections.some(d => d.key === b.section) || cats.some(c => c.name === b.section)))

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
