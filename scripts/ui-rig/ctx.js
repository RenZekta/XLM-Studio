// node ctx.js <tree> <out.json> [port]
// The context size row: typed value, the 2x ladder, automatic YaRN scaling, reset, and Automatic Context Fill.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const CARD = `document.querySelector('.card-expand-btn').closest('.model-card')`
const ROW = `[...(${CARD}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith('Context Size'))`
const OVR = `[...document.querySelectorAll('.spec-widget')].find(w => w.querySelector('.mmproj-widget-title')?.innerText.trim() === 'Automatic Context Fill')`

;(async () => {
  await R.startX()
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {})], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap0 = R.snapper(app, ROW, res)
  // Beside the text, the row's markup: classes and inline styles.
  const snap = async name => {
    await snap0(name)
    res[`${name} | html`] = (await app.ev(`(${ROW})?.outerHTML ?? 'NO ROW'`)).split(app.run).join('<RUN>').replace(/class="([^"]*)"/g, (m, c) => `class="${c.trim().split(/\s+/).join(' ')}"`)
  }
  const type = val => app.ev(`(() => { const i = (${ROW}).querySelector('input[type=text], input[type=number]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); return 'ok' })()`)
  const check = label => app.ev(`[...(${ROW}).querySelectorAll('label')].find(l => l.innerText.includes(${JSON.stringify(label)})).querySelector('input').click()`)
  const reset = () => app.ev(`(${ROW}).querySelector('.cmd-reset-btn')?.click()`)
  await snap('00 initial')
  await type('65536'); await snap('01 typed 65536')
  await check('2x'); await snap('02 2x increments on')
  await check('2x'); await snap('03 2x increments off')
  await check('YaRN'); await snap('04 yarn on')
  await type('500000'); await snap('05 typed 500000 under yarn')
  await check('YaRN'); await snap('06 yarn off')
  await type('32768'); await reset(); await snap('07 reset')
  await app.ev(`(${OVR}).querySelector('input[type=checkbox]').click()`); await snap('08 automatic context fill on')
  await app.ev(`(${OVR}).querySelector('input[type=checkbox]').click()`); await snap('09 automatic context fill off')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
