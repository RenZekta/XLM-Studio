// node server.js <tree> <out.json> [port]
// The server block: port, serving on the local network, API key (the saved port is in the snapshot as __serverPort).
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const W = `[...document.querySelectorAll('.collapsible-section')].find(w => w.querySelector('.collapsible-toggle')?.innerText.includes('Server'))`

;(async () => {
  await R.startX()
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {})], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const typeInto = (selector, val) => app.ev(`(() => { const i = (${W}).querySelector(${JSON.stringify(selector)}); if (!i) return 'none'; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 'ok' })()`)
  await snap('00 initial (closed)')
  await app.ev(`(${W}).querySelector('.collapsible-toggle').click()`); await snap('01 opened')
  await typeInto('input.cmd-input', '8099'); await snap('02 port 8099')
  await app.ev(`(${W}).querySelector('input[type=checkbox]').click()`); await snap('03 serve on local network')
  res.inputs = await app.ev(`[...(${W}).querySelectorAll('input')].map(i => i.type + ':' + (i.placeholder || ''))`)
  await typeInto('input[placeholder="none"]', 'sekret'); await snap('04 api key')
  await app.ev(`(${W}).querySelector('input[type=checkbox]').click()`); await snap('05 local only again')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
