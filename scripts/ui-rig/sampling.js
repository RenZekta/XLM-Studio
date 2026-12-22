// node sampling.js <tree> <out.json> [port]
// The sampling presets row: applying each preset, then a hand-set value that the row's highlight and reset follow.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const W = `document.querySelector('.sampling-presets-row')`
const CARD = `document.querySelector('.card-expand-btn').closest('.model-card')`

;(async () => {
  await R.startX()
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {})], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, `${W}?.closest('.params-scroll-area') ?? ${W}`, res)
  const options = () => app.ev(`[...document.querySelectorAll('.select-menu-option')].map(o => o.innerText.trim())`)
  const open = () => app.ev(`(${W}).querySelector('.select-menu-btn').click()`)
  const pick = i => app.ev(`(() => { const o = [...document.querySelectorAll('.select-menu-option')][${i}]; if (!o) return 'none'; o.click(); return 'ok' })()`)
  const setIn = (label, val) => app.ev(`(() => { const r = [...(${CARD}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith(${JSON.stringify(label)})); if (!r) return 'none'; const i = r.querySelector('input[type=text], input[type=number]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); return 'ok' })()`)
  await snap('00 initial')
  await open(); const names = await options(); res['01 presets'] = { names }; await app.ev(`document.body.click()`)
  for (let i = 0; i < names.length; i++) {
    await open(); await R.sleep(300); await pick(i); await snap(`1${i} preset ${names[i]}`)
  }
  await setIn('Temperature', '0.42'); await snap('20 temperature set by hand')
  await app.ev(`(() => { const b = [...(${CARD}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith('Temperature'))?.querySelector('.cmd-reset-btn'); if (b) b.click() })()`); await snap('21 temperature reset')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
