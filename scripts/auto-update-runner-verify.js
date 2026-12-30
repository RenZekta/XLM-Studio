// Verifies that an update requested during an active run gets one follow-up.
//
//   node scripts/auto-update-runner-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-update-runner-'))
const out = path.join(tmp, 'runner.js')
esbuild.buildSync({ entryPoints: [path.join(root, 'src/main/autoUpdateRunner.ts')], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
const { createAutoUpdateRunner } = require(out)

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed++
}
const tick = () => new Promise(resolve => setImmediate(resolve))

async function main() {
  let calls = 0
  const resolvers = []
  const run = createAutoUpdateRunner(() => {
    calls++
    return new Promise(resolve => resolvers.push(resolve))
  })
  const first = run()
  const overlapping = run()
  check('an overlapping request shares the active run', calls === 1 && first === overlapping)
  resolvers.shift()()
  await first
  await tick()
  check('the overlapping request starts one follow-up', calls === 2)
  resolvers.shift()()
  await tick()
  check('the follow-up does not queue another run by itself', calls === 2)

  let singleCalls = 0
  const single = createAutoUpdateRunner(async () => { singleCalls++ })
  await single()
  await tick()
  check('a run without an overlap stays singular', singleCalls === 1)
}

main().then(() => {
  console.log(failed === 0 ? '\nAll checks passed' : `\n${failed} check(s) failed`)
  process.exit(failed === 0 ? 0 : 1)
}).catch(err => { console.error(err); process.exit(1) })
