// node rowdom.js <tree> <out.json> [port] [llama|strata]
// The structure of every parameter row in the Common and Full views: tags, classes and input types, no text. A
// restructured row that draws the same still has to have the same elements, because the layout is CSS on them.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222', engine = 'llama'] = process.argv.slice(2)
const W = `document.querySelector('.card-expand-btn').closest('.model-card')`
const SKELETON = `(function sk(n) {
  if (n.nodeType !== 1) return ''
  const cls = [...n.classList].sort().join('.')
  const t = n.tagName.toLowerCase() + (cls ? '.' + cls : '') + (n.tagName === 'INPUT' ? '[' + n.type + ']' : '')
  const kids = [...n.children].map(sk).join(',')
  return kids ? t + '(' + kids + ')' : t
})`

;(async () => {
  await R.startX()
  const model = '/__RUN__/models/Gemma-PLE-Test/Gemma-PLE-Test-F32.gguf'
  const strata = engine === 'strata'
  const t = strata
    ? R.tpl('t1', 'T1', { __lastPreset: 'quick', '--family': 'qwen4-35b-a3b', '--model': 'UD-Q4_K_XL', '--context': 65536, '--kv': 'q4_0' }, { engine: 'strata', backendKey: null, modelPath: model })
    : R.tpl('t1', 'T1', { __lastPreset: 'quick', '--ctx-size': 4096, '--parallel': 2, '--cache-type-k': 'q8_0', '--threads': 3 }, { modelPath: model })
  const app = await R.launch(tree, [t], Number(port))
  await R.openEditor(app)
  const h = R.helpers(app, W)
  const res = {}
  const rows = () => app.ev(`(() => { const sk = ${SKELETON}; return [...(${W}).querySelectorAll('.cmd-row')].map(r => ({ arg: r.querySelector('.cmd-arg')?.innerText.trim() || '', dom: sk(r) })) })()`)
  await R.sleep(1500)
  res.common = await rows()
  await h.click('Full'); await R.sleep(700)
  res.full = await rows()
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
