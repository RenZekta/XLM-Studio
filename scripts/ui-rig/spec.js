// node spec.js <tree> <out.json> [port] [A|B]
// A: a fresh Template (auto-applied method, candidates, sliders, KV types, modifiers). B: a Template with a method set by hand.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222', which = 'A'] = process.argv.slice(2)
const W = `[...document.querySelectorAll('.spec-widget')].find(w => w.innerText.includes('Speculative Decoding'))`

;(async () => {
  await R.startX()
  const args = which === 'A' ? {} : { '--spec-type': 'draft-simple,ngram-mod', '--spec-draft-model': '/tmp/x/draft.gguf', '--spec-draft-n-max': 9, __spec_manual: true, '--spec-draft-type-k': 'f16' }
  const app = await R.launch(tree, [R.tpl('t1', 'T1', args)], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const h = R.helpers(app, W)
  const rowInput = (label, val) => app.ev(`(() => { const r = [...(${W}).querySelectorAll('.cmd-row')].find(r => r.innerText.includes(${JSON.stringify(label)})); const i = r.querySelector('input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(val)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur() })()`)
  const clickBtn = (selector, label) => app.ev(`(() => { const b = [...(${W}).querySelectorAll(${JSON.stringify(selector)})].find(b => (b.title || b.innerText).includes(${JSON.stringify(label)})); if (b) b.click(); return b ? 'ok' : 'none' })()`)
  const checkbox = label => app.ev(`[...(${W}).querySelectorAll('label')].find(l => l.innerText.includes(${JSON.stringify(label)})).querySelector('input').click()`)
  const method = async name => { await h.rowButton('.spec-widget-row', 'Method'); await h.pickOption(name) }
  await snap('00 initial')
  if (which === 'A') {
    await h.rowButton('.spec-widget-row', 'Method')
    res.menu = await app.ev(`[...document.querySelectorAll('.select-menu-option')].map(o => o.innerText.trim())`)
    await h.pickOption('Off'); await snap('01 off')
    await method('Native MTP'); await snap('02 native mtp')
    await method('Draft Model'); await snap('03 draft model')
    await h.typeInto('input.cmd-input', '/tmp/x/draft.gguf'); await snap('04 sidecar typed')
    await clickBtn('button.spec-candidate-btn', 'EAGLE3'); await snap('05 candidate eagle3')
    await clickBtn('button.spec-candidate-btn', 'DSpark2'); await snap('06 candidate dspark2')
    await rowInput('Max Draft Tokens', '12'); await snap('07 max draft 12')
    await rowInput('Draft Probability', '0.33'); await snap('08 probability 0.33')
    await clickBtn('button.cmd-reset-btn', 'Reset to'); await snap('09 reset the first')
    await h.rowButton('.cmd-row', 'Draft Model KV Cache Type (K)'); await h.pickOption('f16'); await snap('10 draft KV K f16')
    await checkbox('N-gram Map (K4V)'); await snap('11 k4v on')
    await rowInput('Match Window Size', '20'); await snap('12 k4v window 20')
    await checkbox('N-gram Modifier'); await snap('13 modifier on')
    await method('Off'); await snap('14 off keeps the modifiers')
    await checkbox('N-gram Map (K4V)'); await checkbox('N-gram Modifier'); await snap('15 modifiers off')
  } else {
    await clickBtn('button.cmd-reset-btn', 'Reset to'); await snap('01 reset')
    await method('EAGLE3'); await snap('02 eagle3 keeps the modifier')
    await checkbox('N-gram Modifier'); await snap('03 modifier off')
    await method('Off'); await snap('04 off')
    await method('DFlash2'); await snap('05 dflash2')
  }
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
