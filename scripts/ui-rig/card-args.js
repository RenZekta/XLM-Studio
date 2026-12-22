// node card-args.js <tree> <out.json> [port]
// A custom card engine whose launch uses -p for the port: the Custom Arguments box marks the flags the launch
// fills in, highlights the ones the card lists, imports them into their controls, and the command follows.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const W = `document.querySelector('.card-expand-btn').closest('.model-card')`
const CARD = {
  cardVersion: 1, id: 'my-engine', label: 'My Engine', engine: { detect: { files: ['run'] }, folder: 'MyEngine' },
  launch: { file: 'start.sh', argv: ['-m', '{model}', '-p', '{port}', '{params}'] },
  params: { categories: [{ name: 'General', commands: [
    { arg: '--ctx', label: 'Context', type: 'number', description: 'Context size.' },
    { arg: '--kv', label: 'KV type', type: 'select', description: 'Cache type.', options: ['f16', 'q8_0', 'q4_0'] }
  ] }] }
}

;(async () => {
  await R.startX()
  const model = '/__RUN__/models/Gemma-PLE-Test/Gemma-PLE-Test-F32.gguf'
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {}, { engine: 'my-engine', backendKey: null, modelPath: model })], Number(port), { 'engine-cards/my-engine.json': CARD })
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const h = R.helpers(app, W)
  const setBox = val => app.ev(`(() => { const i = (${W}).querySelector('.custom-args-input'); if (!i) return 'none'; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 'ok' })()`)
  await R.sleep(1500)
  await snap('00 initial')
  res.box = await setBox('-p 1 --port 2 --kv q4_0 --foo bar'); await R.sleep(500)
  res.hasBox = await app.ev(`!!(${W}).querySelector('.custom-args-input')`)
  await snap('01 typed')
  await h.click('Import detected tags (1)'); await R.sleep(500); await snap('02 imported')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
