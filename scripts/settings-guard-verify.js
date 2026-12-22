// Verifies that a settings file that cannot be read is kept before the defaults take its place,
// and the two defaults that were changed (Update tracked engines automatically on, Strata's
// Update before launch off).
//
//   node scripts/settings-guard-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-guard-'))
const out = path.join(tmp, 'guard.js')
esbuild.buildSync({ entryPoints: [path.join(root, 'src/main/settingsGuard.ts')], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
const G = require(out)

;(async () => {
  const file = path.join(tmp, 'settings.json')
  check('no settings file, nothing to keep', (await G.keepUnreadableSettings(file)) === null && fs.readdirSync(tmp).filter(n => n.includes('unreadable')).length === 0)
  fs.writeFileSync(file, '{ "templates": [ "my own settings", ')
  const kept = await G.keepUnreadableSettings(file)
  check('an unreadable file is copied beside the original, with its content', !!kept && path.dirname(kept) === tmp && /^settings\.unreadable-\d+\.json$/.test(path.basename(kept)) && fs.readFileSync(kept, 'utf8') === fs.readFileSync(file, 'utf8'), String(kept))
  check('the original is left where it is', fs.existsSync(file))
  const again = await G.keepUnreadableSettings(file)
  check('the same file is kept once, however many times it fails to load', again === kept && fs.readdirSync(tmp).filter(n => n.includes('unreadable')).length === 1)
  await new Promise(r => setTimeout(r, 20))
  fs.writeFileSync(file, '{ broken again')
  const second = await G.keepUnreadableSettings(file)
  check('a changed file is kept as well, the first copy stays', !!second && second !== kept && fs.existsSync(kept) && fs.readFileSync(second, 'utf8') === '{ broken again')

  // ----- the resilience helpers -----
  check('the mirror sits beside the settings under a fixed name', path.basename(G.lastGoodSettingsPath(file)) === 'settings.last-good.json' && path.dirname(G.lastGoodSettingsPath(file)) === tmp)

  const wfile = path.join(tmp, 'write-me.json')
  await G.writeJsonAtomic(wfile, JSON.stringify({ a: 1 }))
  check('writeJsonAtomic leaves the content and no leftovers', fs.readFileSync(wfile, 'utf8') === '{"a":1}' && fs.readdirSync(tmp).filter(n => n.endsWith('.tmp')).length === 0)
  await G.writeJsonAtomic(wfile, JSON.stringify({ a: 2 }))
  check('writeJsonAtomic replaces a file that is already there', fs.readFileSync(wfile, 'utf8') === '{"a":2}')
  G.writeFileSyncAtomic(wfile, JSON.stringify({ a: 3 }))
  check('the synchronous atomic write does the same', fs.readFileSync(wfile, 'utf8') === '{"a":3}' && fs.readdirSync(tmp).filter(n => n.endsWith('.tmp')).length === 0)
  check('a rename onto a directory fails fast (a non-transient error is not retried)', await G.writeJsonAtomic(tmp, 'x').then(() => false).catch(() => true))

  const late = path.join(tmp, 'appears-later.json')
  const reader = G.readTextWithRetry(late)
  setTimeout(() => fs.writeFileSync(late, 'there after all'), 350)
  check('a read that fails transiently succeeds once the file is let go', await reader === 'there after all')
  const gone = path.join(tmp, 'never-there.json')
  const t0 = Date.now()
  const readErr = await G.readTextWithRetry(gone).then(() => null, e => e.code)
  check('a missing file gives up after retries with the real error', readErr === 'ENOENT' && Date.now() - t0 >= 800)

  // ----- defaults -----
  const src = fs.readFileSync(path.join(root, 'src/main/ipc.ts'), 'utf8')
  check('Update tracked engines automatically is on by default, a saved choice is kept', /autoUpdateTrackedEngines: true,/.test(src) && /typeof data\.autoUpdateTrackedEngines === 'boolean' \? data\.autoUpdateTrackedEngines : DEFAULT_SETTINGS\.autoUpdateTrackedEngines/.test(src) && !/autoUpdateTrackedEngines: false/.test(src))
  check('Strata Update before launch is off by default everywhere, a saved choice is kept', !/pullBeforeLaunch: true/.test(src) && /pullBeforeLaunch: false, parallelOverride: null, data: \{ \.\.\.DEFAULT_STRATA_DATA \}/.test(src) && /typeof raw\?\.pullBeforeLaunch === 'boolean' \? raw\.pullBeforeLaunch : false/.test(src))
  check('a failed load keeps the file before it returns the defaults', /keepUnreadableSettings\(SETTINGS_PATH\)/.test(src))
  check('saves go through the atomic write, with the mirror kept beside them', /writeJsonAtomic\(SETTINGS_PATH, text\)/.test(src) && /writeJsonAtomic\(lastGoodSettingsPath\(SETTINGS_PATH\), text\)/.test(src))
  check('a load falls back on the mirror before the defaults', /mergedSettings\(JSON\.parse\(await readTextWithRetry\(lastGoodSettingsPath\(SETTINGS_PATH\)\)\)\)/.test(src))
  check('every Template and folder-list save uses the atomic synchronous write', (src.match(/writeFileSyncAtomic\(/g) || []).length >= 10 && !/writeFileSync\(fp|writeFileSync\(join\(TEMPLATES_DIR|writeFileSync\(FOLDERS_FILE|writeFileSync\(otherPath/.test(src))

  // ----- the Settings page groups -----
  const view = fs.readFileSync(path.join(root, 'src/renderer/src/components/SettingsView.tsx'), 'utf8')
  const group = view.slice(view.indexOf('<CollapsibleGroup', view.indexOf('Engine Tracker</div>')), view.indexOf('</CollapsibleGroup>', view.indexOf('Engine Tracker</div>')))
  check('the settings of the Engine Tracker are in a collapsible group, closed to begin with', /title="Settings"/.test(group) && !/defaultOpen/.test(group.split('>')[0]) && (group.match(/settings-row-label/g) || []).length === 8)
  check('adding an engine and the tracked list stay outside it', !/Add engine from link/.test(group) && !/tracker-card/.test(group) && view.indexOf('Add engine from link') > view.indexOf('</CollapsibleGroup>', view.indexOf('Engine Tracker</div>')))
  const cards = fs.readFileSync(path.join(root, 'src/renderer/src/components/EngineCardsSection.tsx'), 'utf8')
  check('the Engine Cards are in a collapsible group, with their count beside it', /<CollapsibleGroup title="Cards" summary=/.test(cards) && /<\/CollapsibleGroup>/.test(cards))
  const comp = fs.readFileSync(path.join(root, 'src/renderer/src/components/CollapsibleGroup.tsx'), 'utf8')
  check('the group is closed unless told otherwise and uses the existing collapsible look', /defaultOpen = false/.test(comp) && /collapsible-section/.test(comp) && /aria-expanded/.test(comp))

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
