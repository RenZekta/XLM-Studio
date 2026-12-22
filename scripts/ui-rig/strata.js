// node strata.js <tree> <out.json> [port]
// The Strata editor: presets, Common/Full, the context row with its two switches, selects, switches, resets, and the
// memory lines. Runs without an installed engine (the app falls back to its bundled table); the model is the
// rig's file with a per-layer embedding table, so the Qwen4 memory plan applies.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const W = `document.querySelector('.card-expand-btn').closest('.model-card')`
const ROW = label => `[...(${W}).querySelectorAll('.cmd-row')].find(r => r.querySelector('.cmd-label')?.innerText.trim().startsWith(${JSON.stringify(label)}))`

;(async () => {
  await R.startX()
  const model = '/__RUN__/models/Gemma-PLE-Test/Gemma-PLE-Test-F32.gguf'
  const args = { __lastPreset: 'fullauto', '--family': 'qwen4-35b-a3b', '--model': 'UD-Q4_K_XL' }
  const app = await R.launch(tree, [R.tpl('t1', 'T1', args, { engine: 'strata', backendKey: null, modelPath: model })], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const h = R.helpers(app, W)
  const labels = () => app.ev(`[...(${W}).querySelectorAll('.cmd-row')].map(r => r.querySelector('.cmd-label')?.innerText.trim().split('\\n')[0]).join(' | ')`)
  const typeIn = (label, val) => app.ev(`(() => { const r = ${ROW(label)}; const i = r?.querySelector('input[type=text], input[type=number]'); if (!i) return 'none'; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 'ok' })()`)
  const check = (label, text) => app.ev(`(() => { const l = [...(${ROW(label)}).querySelectorAll('label')].find(l => l.innerText.includes(${JSON.stringify(text)})); l?.querySelector('input').click(); return l ? 'ok' : 'none' })()`)
  const flip = label => app.ev(`(() => { const i = (${ROW(label)})?.querySelector('input[type=checkbox]'); if (!i) return 'none'; i.click(); return 'ok' })()`)
  const reset = label => app.ev(`(() => { const b = (${ROW(label)})?.querySelector('.cmd-reset-btn'); if (!b) return 'none'; b.click(); return 'ok' })()`)
  const pick = async (label, opt) => {
    await app.ev(`(${ROW(label)})?.querySelector('.select-menu-btn')?.click()`); await R.sleep(300)
    return h.pickOption(opt)
  }
  res.labelsCommon = await labels()
  await snap('00 initial')
  await h.click('Full'); await R.sleep(500); res.labelsFull = await labels(); await snap('01 full view')
  await h.click('Quick'); await snap('02 quick')
  await typeIn('Context', '65536'); await snap('03 context 65536')
  await check('Context', '2x'); await snap('04 2x on')
  await check('Context', '2x'); await snap('05 2x off')
  await check('Context', 'YaRN'); await snap('06 yarn on')
  await typeIn('Context', '500000'); await snap('07 context 500000 under yarn')
  await check('Context', 'YaRN'); await snap('08 yarn off')
  await reset('Context'); await snap('09 context reset')
  await pick('KV Cache', 'q4_0'); await snap('10 kv q4_0')
  await reset('KV Cache'); await snap('11 kv reset')
  await flip('Speed Projection'); await snap('12 speed projection on')
  await typeIn('Parallel', '3'); await snap('13 parallel 3')
  await pick('Low-RAM', 'on'); await snap('14 low ram on')
  await h.click('FULL\nAUTO'); await snap('15 full auto')
  await h.click('Full'); await R.sleep(400); await snap('16 full view again')
  await pick('Model Family', 'ling-3.2-air'); await snap('17 family ling')
  await typeIn('Custom Build Name', 'mybuild'); await snap('18 custom build name')
  // Search looks through every parameter; Custom Arguments are kept in the Template.
  const setBox = (sel, val) => app.ev(`(() => { const i = (${W}).querySelector(${JSON.stringify(sel)}); if (!i) return 'none'; const proto = i.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 'ok' })()`)
  await h.click('Common'); await R.sleep(300)
  await setBox('.params-search-box input', 'kv'); await R.sleep(300); await snap('19 search kv')
  await setBox('.params-search-box input', 'zzzz'); await R.sleep(300); await snap('20 search with no match')
  await setBox('.params-search-box input', ''); await R.sleep(300); await snap('21 search cleared')
  await setBox('.custom-args-input', '--kv q4_0 --foo bar'); await R.sleep(400); await snap('22 custom arguments typed, one supported')
  await h.click('Import detected tags (1)'); await R.sleep(400); await snap('23 supported flag imported into its control')
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
