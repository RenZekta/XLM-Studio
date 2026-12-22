// node overrides.js <tree> <out.json> [port]
// The per-Template override widgets: minimum context, automatic context fill, base URL, checkpoint saving.
const fs = require('fs')
const R = require('./rig')

const [tree, out, port = '9222'] = process.argv.slice(2)
const TITLES = ['Minimum Context Override', 'Automatic Context Fill', 'Base URL Override', 'Automatic Checkpoint Saving']
const W = title => `[...document.querySelectorAll('.spec-widget')].find(w => w.querySelector('.mmproj-widget-title')?.innerText.trim() === ${JSON.stringify(title)})`

;(async () => {
  await R.startX()
  const app = await R.launch(tree, [R.tpl('t1', 'T1', {})], Number(port))
  await R.openEditor(app)
  const res = {}
  const snaps = Object.fromEntries(TITLES.map(t => [t, R.snapper(app, W(t), res)]))
  const flip = title => app.ev(`(${W(title)}).querySelector('input[type=checkbox]').click()`)
  const pick = (title, txt) => app.ev(`[...(${W(title)}).querySelectorAll('button')].find(b => b.innerText.trim() === ${JSON.stringify(txt)}).click()`)
  // A snapshot per widget keeps its own text in the result; the arguments are those of the whole Template.
  const all = async name => { for (const t of TITLES) await snaps[t](`${name} | ${t}`) }
  await all('00 initial')
  await flip('Minimum Context Override'); await all('01 ignore minimum on')
  await flip('Automatic Context Fill'); await all('02 auto fill on')
  await flip('Base URL Override'); await all('03 ignore base url on')
  await pick('Automatic Checkpoint Saving', 'Disabled'); await all('04 checkpoint disabled')
  await pick('Automatic Checkpoint Saving', 'Enabled'); await all('05 checkpoint enabled')
  await pick('Automatic Checkpoint Saving', 'Follow global'); await all('06 checkpoint follow')
  await flip('Automatic Context Fill'); await flip('Minimum Context Override'); await flip('Base URL Override'); await all('07 all off')
  res.order = await app.ev(`[...document.querySelectorAll('.spec-widget .mmproj-widget-title, .mmproj-widget .mmproj-widget-title')].map(t => t.innerText.trim())`)
  fs.writeFileSync(out, JSON.stringify(res, null, 1))
  app.stop(); R.stopX()
})().catch(e => { console.error(e); R.stopX(); process.exit(1) })
