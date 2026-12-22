// node mmproj.js <tree> <out.json> [port] [A|B]
// A: a fresh Template (toggle, offload modes, projector choice, GPU row). B: a Template with a manual projector path.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222', which = 'A'] = process.argv.slice(2)
const W = `[...document.querySelectorAll('.mmproj-widget')].find(w => w.innerText.includes('Multimodal Projector'))`

;(async () => {
  await R.startX()
  const args = which === 'A' ? {} : { '--mmproj': '/tmp/x/custom.gguf', __mmproj_manual: true, __mmproj_enabled: true, __mmproj_pinned: true }
  const app = await R.launch(tree, [R.tpl('t1', 'T1', args)], Number(port))
  await R.openEditor(app)
  const res = {}
  const snap = R.snapper(app, W, res)
  const h = R.helpers(app, W)
  await snap('00 initial')
  if (which === 'A') {
    await h.toggle(); await snap('01 toggle off')
    await h.toggle(); await snap('02 toggle on')
    await h.click('Disabled'); await snap('03 offload disabled')
    await h.click('Enabled'); await snap('04 offload enabled')
    await h.click('Follow global'); await snap('05 offload follow')
    await h.rowButton('.mmproj-widget-row', 'Detected projector'); await R.sleep(400)
    await h.pickOption('F16 ('); await snap('06 pick F16')
    await h.click('Disabled'); await snap('07 offload disabled for the GPU row')
    await h.rowButton('.mmproj-widget-row', 'Projector GPU'); await R.sleep(400)
    res.gpuMenu = await app.ev(`[...document.querySelectorAll('.select-menu-option')].map(o => o.innerText.trim())`)
    await h.pickOption('CUDA1'); await snap('08 gpu CUDA1')
    await h.rowButton('.mmproj-widget-row', 'Projector GPU'); await h.pickOption('Auto'); await snap('09 gpu auto')
    await h.click('Manual'); await R.sleep(1500); h.escape(); await snap('10 manual click, picker cancelled')
  } else {
    await h.typeInto('.mmproj-manual-row input', '/tmp/x/other.gguf'); await snap('01 manual path typed')
    await h.click('Use detected'); await snap('02 use detected')
    await h.click('Manual'); await R.sleep(1500); h.escape(); await snap('03 manual click, picker cancelled')
    await h.click('Automatic'); await snap('04 automatic')
  }
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
