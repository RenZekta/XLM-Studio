// Verifies that an explicit Open Chat request reloads only its existing tab.
//
//   node scripts/chat-tabs-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-tabs-'))
const out = path.join(tmp, 'tabs.js')
esbuild.buildSync({ entryPoints: [path.join(root, 'src/shared/chatTabs.ts')], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
const { addChatTab } = require(out)

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed++
}

const oldTemplate = { id: 'old', name: 'Old', engineChatUi: false }
const newTemplate = { id: 'new', name: 'New', engineChatUi: true }
const initial = [{ url: 'http://127.0.0.1:1234', name: 'Old', template: oldTemplate, revision: 0 }]
const added = addChatTab(initial, { url: 'http://127.0.0.1:9000', name: 'Other' })
check('a new URL adds a tab without reloading the old one', !added.reloaded && added.tabs.length === 2 && added.tabs[0].revision === 0 && added.tabs[1].revision === 0)

const reloaded = addChatTab(added.tabs, { url: 'http://127.0.0.1:1234', name: 'New', ctxSize: 8192, template: newTemplate })
check('the same URL is marked for reload', reloaded.reloaded && reloaded.tabs[0].revision === 1)
check('the reload updates the tab metadata', reloaded.tabs[0].name === 'New' && reloaded.tabs[0].ctxSize === 8192 && reloaded.tabs[0].template === newTemplate)
check('other tabs keep their identity and revision', reloaded.tabs[1] === added.tabs[1])

const preserved = addChatTab(reloaded.tabs, { url: 'http://127.0.0.1:1234', name: 'New again' })
check('a later reload preserves context when none is supplied', preserved.tabs[0].revision === 2 && preserved.tabs[0].template === newTemplate)

console.log(failed === 0 ? '\nAll checks passed' : `\n${failed} check(s) failed`)
process.exit(failed === 0 ? 0 : 1)
