// Verifies how the app learns what an installed engine can do: the card's launch.probe (Ares: `--help-json`, whose
// `architectures` lists the `general.architecture` names the build loads), the reading of its output, the run with
// its cache, and the Ares card's architecture rule that is driven by it.
//
//   node scripts/engine-facts-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-facts-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const C = bundle('src/shared/engineCard.ts', 'card')
const K = bundle('src/shared/cardContext.ts', 'ctx')
const X = bundle('src/shared/cardExpr.ts', 'expr')
const R = bundle('src/shared/cardRules.ts', 'rules')
const P = bundle('src/main/engineProbe.ts', 'probe')

const ares = JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards/ares.json'), 'utf8'))
const probe = { argv: ['--help-json'], architectures: 'architectures' }

// The shape of `ares --help-json` (crates/server/src/options.rs on the server/help-json-architectures branch).
const helpJson = archs => JSON.stringify({ ares: 'ares 0.9.0 (abc1234 2026-12-19)', architectures: archs, options: [{ flag: '--context', key: 'context', kind: 'number' }], preset_keys: ['context'] }, null, 2)

// ----- reading the output -----
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
check('the architectures are read from the key the card names', same(C.parseProbeOutput(helpJson(['qwen35', 'qwen4exp', 'muse-glimmer']), probe), { architectures: ['qwen35', 'qwen4exp', 'muse-glimmer'] }))
check('an older build with no such key does not know, which is not a list of none', same(C.parseProbeOutput(JSON.stringify({ ares: 'x', options: [] }), probe), { architectures: null }))
check('output that is not JSON, or not an object, or an empty answer is not known', ['', 'not json', '[]', '"x"', 'null', 'Usage: ares [OPTIONS]'].every(t => same(C.parseProbeOutput(t, probe), { architectures: null })))
check('a list of the wrong things is not known', [[1, 2], ['ok', ''], ['x'.repeat(101)], 'qwen35', { a: 1 }, null, Array(501).fill('a')].every(v => same(C.parseProbeOutput(JSON.stringify({ architectures: v }), probe), { architectures: null })))
check('an empty list is a list (a build that runs nothing is known to)', same(C.parseProbeOutput(JSON.stringify({ architectures: [] }), probe), { architectures: [] }))
check('names are kept once', same(C.parseProbeOutput(JSON.stringify({ architectures: ['a', 'b', 'a'] }), probe), { architectures: ['a', 'b'] }))
check('a path of keys joined by dots reaches into the JSON, and a broken one does not throw', same(C.parseProbeOutput(JSON.stringify({ models: { architectures: ['x'] } }), { argv: ['x'], architectures: 'models.architectures' }), { architectures: ['x'] }) && same(C.parseProbeOutput(JSON.stringify({ models: 5 }), { argv: ['x'], architectures: 'models.architectures' }), { architectures: null }) && same(C.parseProbeOutput(JSON.stringify({ architectures: ['x'] }), { argv: ['x'] }), { architectures: null }))
check('a key like __proto__ finds nothing', same(C.parseProbeOutput('{"a":1}', { argv: ['x'], architectures: 'a.__proto__' }), { architectures: null }) && same(C.parseProbeOutput('{}', { argv: ['x'], architectures: 'constructor' }), { architectures: null }))

// ----- the card -----
const raw = () => JSON.parse(JSON.stringify(ares))
const withProbe = p => { const c = raw(); c.launch.probe = p; return C.validateEngineCard(c) }
check('the Ares card asks the build for --help-json and reads architectures', ares.launch.probe && same(ares.launch.probe, probe))
check('a valid probe loads without warnings', (() => { const v = withProbe(probe); return v.errors.length === 0 && v.warnings.length === 0 })())
check('a probe with a placeholder, an empty list or no list is refused', ['{model}', ''].every(a => withProbe({ argv: [a], architectures: 'architectures' }).errors.some(e => /launch\.probe\.argv/.test(e))) && withProbe({ argv: [], architectures: 'a' }).errors.length > 0 && withProbe({ architectures: 'a' }).errors.length > 0)
check('a probe that names nothing to read, or a bad key, or an unknown key is told', withProbe({ argv: ['--x'] }).warnings.some(w => /names nothing to read/.test(w)) && withProbe({ argv: ['--x'], architectures: 'a b' }).errors.some(e => /launch\.probe\.architectures/.test(e)) && withProbe({ argv: ['--x'], architectures: 'a', extra: 1 }).warnings.some(w => /extra/.test(w)))
check('the card without a probe is as valid as before', (() => { const c = raw(); delete c.launch.probe; const v = C.validateEngineCard(c); return v.errors.length === 0 && v.warnings.length === 0 })())

// ----- the expression language -----
const ctx = (arch, facts) => ({ ...K.emptyCardContext('linux'), model: arch === null ? null : { ...K.emptyCardContext('linux').model, path: '/m.gguf', fileName: 'm.gguf', arch, sizeMB: 1, contextLength: null, layers: null, expertCount: null, expertUsedCount: null, hiddenSize: null, headCount: null, kvHeads: null, isMoe: false, hasMtp: false }, engine: facts })
check('an empty context knows no architectures', same(K.emptyCardContext('linux').engine, { architectures: null }))
check('rules may name the engine, and join lists', R.evalCardExpr("join(engine.architectures, ' / ')", ctx('x', { architectures: ['a', 'b'] })) === 'a / b' && R.evalCardExpr('join(engine.architectures)', ctx('x', { architectures: ['a', 'b'] })) === 'a, b' && R.evalCardExpr('join(engine.architectures)', ctx('x', { architectures: null })) === null)
check('contains tests a name in the list', R.evalCardExpr("contains(engine.architectures, 'b')", ctx('x', { architectures: ['a', 'b'] })) === true && R.evalCardExpr("contains(engine.architectures, 'c')", ctx('x', { architectures: ['a', 'b'] })) === false)

// ----- the Ares rule -----
const card = C.validateEngineCard(raw()).card
const warnings = (arch, facts) => R.resolveCard(card, {}, ctx(arch, facts)).warnings
const listed = { architectures: ['qwen35', 'qwen4exp', 'muse-glimmer'] }
check('a model of an architecture the build does not run gets a red warning that names the ones it does', (() => { const w = warnings('llama', listed); return w.length === 1 && w[0].tone === 'danger' && /qwen35, qwen4exp, muse-glimmer/.test(w[0].text) && /This model is llama/.test(w[0].text) })(), JSON.stringify(warnings('llama', listed)))
check('the architecture of a branch that adds one is not warned about once the build lists it', warnings('muse-glimmer', listed).length === 0 && warnings('muse-glimmer', { architectures: ['qwen35', 'qwen4exp'] }).length === 1)
check('the names are compared in lower case, as the build spells them', warnings('Qwen35', listed).length === 0)
check('nothing is said when the build is not known (no build yet, an older one, no model)', warnings('llama', { architectures: null }).length === 0 && warnings(null, listed).length === 0)
check('every other rule of the card still works (the dense-model rule hides the expert options)', (() => { const r = R.resolveCard(card, {}, ctx('qwen35', listed)); return r.hidden.has('--expert-prune') && r.hidden.has('--mtp-window') })())

// ----- running the build -----
const posix = process.platform !== 'win32'
const exe = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f }
;(async () => {
  if (!posix) {
    console.log('SKIP  running a build (needs a POSIX shell)')
  } else {
    const counter = path.join(tmp, 'runs')
    const good = exe('good', `echo x >> "${counter}"\ncat <<'EOF'\n${helpJson(['qwen35', 'qwen4exp'])}\nEOF`)
    check('the build is run with the probe arguments and its output read', same(await P.probeEngine(good, probe), { architectures: ['qwen35', 'qwen4exp'] }))
    await P.probeEngine(good, probe); await P.probeEngine(good, probe)
    check('an answer is kept for as long as the file is the same: it ran once for three looks', fs.readFileSync(counter, 'utf8').trim().split('\n').length === 1)
    await new Promise(r => setTimeout(r, 15))
    fs.writeFileSync(good, fs.readFileSync(good, 'utf8').replace('qwen4exp', 'muse-glimmer'), { mode: 0o755 })
    check('a rebuilt file is asked again and says what it runs now', same(await P.probeEngine(good, probe), { architectures: ['qwen35', 'muse-glimmer'] }))

    const failCount = path.join(tmp, 'fails')
    const bad = exe('bad', `echo x >> "${failCount}"\nexit 2`)
    check('a build that fails to answer is not known', same(await P.probeEngine(bad, probe), { architectures: null }))
    await P.probeEngine(bad, probe)
    check('a failed run is not kept: the next look asks again', fs.readFileSync(failCount, 'utf8').trim().split('\n').length === 2)

    const oldCount = path.join(tmp, 'olds')
    const old = exe('old', `echo x >> "${oldCount}"\necho '{"ares":"old","options":[]}'`)
    check('a build that answers without the list is not known', same(await P.probeEngine(old, probe), { architectures: null }))
    await P.probeEngine(old, probe)
    check('an answer without the list is kept, it will not grow one', fs.readFileSync(oldCount, 'utf8').trim().split('\n').length === 1)

    const big = exe('big', `head -c 9000000 /dev/zero | tr '\\0' 'a'`)
    check('a build that says far too much is not known, and not waited for', same(await P.probeEngine(big, probe), { architectures: null }))
    check('a file that is not there is not known, and does not throw', same(await P.probeEngine(path.join(tmp, 'nope'), probe), { architectures: null }))
    const envProbe = exe('envp', `printf '{"architectures":["%s"]}' "$PROBE_VAR"`)
    check('the build runs with the environment it is given (an SDK\'s libraries)', same(await P.probeEngine(envProbe, probe, { ...process.env, PROBE_VAR: 'from-env' }), { architectures: ['from-env'] }))
    const cwdProbe = exe('cwdp', `printf '{"architectures":["%s"]}' "$(basename "$PWD")"`)
    check('it runs in the folder of the file, like a launch', same(await P.probeEngine(cwdProbe, probe), { architectures: [path.basename(tmp)] }))
  }

  // ----- the wiring -----
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')
  const ipc = read('src/main/ipc.ts')
  check('the main process answers get-engine-facts for a build inside the engine folders, from the card\'s probe, with the SDK\'s environment', /ipcMain\.handle\('get-engine-facts'/.test(ipc) && /card\?\.launch\.probe/.test(ipc) && /isSafePath\(b, exePath\)\)/.test(ipc.slice(ipc.indexOf("'get-engine-facts'"), ipc.indexOf("'get-engine-facts'") + 900)) && /probeEngine\(exePath, card\.launch\.probe/.test(ipc))
  check('the renderer reaches it through the preload', /getEngineFacts: \(engineId: string, backendPath: string, exe: string\) => ipcRenderer\.invoke\('get-engine-facts'/.test(read('src/preload/index.ts')) && /getEngineFacts/.test(read('src/renderer/src/env.d.ts')))
  const editor = read('src/renderer/src/components/CardParamsEditor.tsx')
  check('the card editor asks for the facts of the Template\'s build and puts them in the rule context', /useEngineFacts\(engine, build\)/.test(editor) && /engineFacts\n?\s*\}\)/.test(editor.replace(/\s+/g, ' ').replace(' }', '\n}')) || /apiKeySet: !!serverOverrides\.apiKey, engineFacts/.test(editor))
  check('the hook asks again when the build changes and asks nothing of an engine with no probe', /\[key\]/.test(read('src/renderer/src/hooks/useEngineFacts.ts')) && /launch\.probe/.test(read('src/renderer/src/hooks/useEngineFacts.ts')))
  check('no non-ASCII character in the new files', !/[^\x00-\x7f]/.test(read('src/main/engineProbe.ts') + read('src/renderer/src/hooks/useEngineFacts.ts') + read('resources/engine-cards/ares.json')))

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
