// node compare.js <before.json> <after.json>: prints what differs between two scenario results (flag order ignored).
const { norm } = require('./rig')
const [a, b] = process.argv.slice(2).map(f => require(require('path').resolve(f)))
let bad = 0
for (const k of Object.keys(a)) {
  if (norm(a[k]) === norm(b[k])) continue
  bad++
  console.log('DIFF', k)
  if (typeof a[k] !== 'object' || a[k].text === undefined) { console.log(' ', JSON.stringify(a[k]).slice(0, 300), '|', JSON.stringify(b[k]).slice(0, 300)); continue }
  for (const f of ['text', 'full']) {
    if (a[k][f] === b[k][f]) continue
    const x = a[k][f].split('\n')
    const y = b[k][f].split('\n')
    for (let i = 0, shown = 0; i < Math.max(x.length, y.length) && shown < 6; i++) if (x[i] !== y[i]) { shown++; console.log(`  ${f}[${i}] before=${JSON.stringify(x[i])} after=${JSON.stringify(y[i])}`) }
  }
  if (norm(a[k].args) !== norm(b[k].args)) { console.log('  args before:', norm(a[k].args).slice(0, 400)); console.log('  args after :', norm(b[k].args).slice(0, 400)) }
}
console.log(`${Object.keys(a).length} snapshots, ${bad} differ`)
process.exit(bad ? 1 : 0)
