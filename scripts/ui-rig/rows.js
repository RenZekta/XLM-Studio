// node rows.js <tree> <out.json> [port]
// The slider rows of the parameter list: sampling values, CPU threads and GPU layers, typed, reset and cleared.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const W = `document.querySelector('.card-expand-btn').closest('.model-card')`

;(async () => {
  await R.startX()
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {})], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const setRow = (label, val) => app.ev(`(() => { const r = [...(${W}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith(${JSON.stringify(label)})); if (!r) return 'none'; const i = r.querySelector('input[type=text], input[type=number]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); return 'ok' })()`)
  const reset = label => app.ev(`(() => { const r = [...(${W}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith(${JSON.stringify(label)})); const b = r?.querySelector('.cmd-reset-btn'); if (b) b.click(); return b ? 'ok' : 'none' })()`)
  res.rows = await app.ev(`[...(${W}).querySelectorAll('.cmd-row')].map(r => r.className.replace(/changed-param/, '').trim() + ' :: ' + r.innerText.replace(/\\n/g, ' | ')).filter(t => /Threads|Temperature|Top-|Min-P|GPU Layers/.test(t))`)
  await snap('00 initial')
  await setRow('Temperature', '1.25'); await snap('01 temperature 1.25')
  await setRow('Top-P', '0.9'); await snap('02 top-p 0.9')
  await setRow('Top-K', '55'); await snap('03 top-k 55')
  await setRow('Min-P', '0.1'); await snap('04 min-p 0.1')
  await setRow('CPU Threads', '6'); await snap('05 threads 6')
  await setRow('GPU Layers', '12'); await snap('08 gpu layers 12')
  await setRow('GPU Layers', 'all'); await snap('09 gpu layers all')
  await reset('GPU Layers'); await snap('10 gpu layers reset')
  await setRow('GPU Layers', '3'); await setRow('GPU Layers', ''); await snap('11 gpu layers cleared')
  await reset('Temperature'); await snap('06 temperature reset')
  await setRow('CPU Threads', ''); await snap('07 threads cleared')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
