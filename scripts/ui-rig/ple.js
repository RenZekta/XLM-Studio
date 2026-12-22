// node ple.js <tree> <out.json> [port]
// The VRAM banner of a model with a per-layer token embedding table (the n-gram table).
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const BANNER = `document.querySelector('.vram-info-banner')`

;(async () => {
  await R.startX()
  const model = '/__RUN__/models/Gemma-PLE-Test/Gemma-PLE-Test-F32.gguf'
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {}, { modelPath: model })], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, BANNER, res)
  await R.sleep(3000)
  await snap('00 model with a PLE table')
  // The rig masks memory figures in its snapshots; the raw lines show the numbers.
  res['01 raw'] = await app.ev(`(${BANNER}).innerText.split('\\n').slice(0, 8).join(' | ')`)
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
