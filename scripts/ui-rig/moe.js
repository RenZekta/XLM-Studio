// node moe.js <tree> <out.json> [port]
// The MoE widget: active experts, and the CPU layers that unlock once GPU layers are set by hand.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const W = `[...document.querySelectorAll('.spec-widget')].find(w => w.querySelector('.mmproj-widget-title')?.innerText.trim() === 'MoE (Mixture of Experts)')`
const CARD = `document.querySelector('.card-expand-btn').closest('.model-card')`

;(async () => {
  await R.startX()
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {})], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const setIn = (scope, label, val) => app.ev(`(() => { const r = [...(${scope}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith(${JSON.stringify(label)})); if (!r) return 'none'; const i = r.querySelector('input[type=text], input[type=number]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); return 'ok' })()`)
  const reset = label => app.ev(`(() => { const r = [...(${W}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith(${JSON.stringify(label)})); const b = r?.querySelector('.cmd-reset-btn'); if (b) b.click(); return b ? 'ok' : 'none' })()`)
  await snap('00 initial (cpu locked)')
  await setIn(W, 'Number of Active Experts', '4'); await snap('01 active experts 4')
  await reset('Number of Active Experts'); await snap('02 active experts reset')
  await setIn(CARD, 'GPU Layers', '12'); await snap('03 gpu layers 12 (cpu unlocked)')
  await setIn(W, 'Force MoE', '3'); await snap('04 cpu moe 3')
  await reset('Force MoE'); await snap('05 cpu moe reset')
  await setIn(CARD, 'GPU Layers', 'auto'); await snap('06 gpu layers auto (locked again)')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
