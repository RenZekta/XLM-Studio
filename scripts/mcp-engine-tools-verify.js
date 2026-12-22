// Verifies the `engine` and `folder` MCP tools: argument checks, what is passed on to the
// app, errors surfacing as tool errors, and that both start switched off.
//
//   node scripts/mcp-engine-tools-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-engine-'))
function load(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron', 'systeminformation'] })
  return require(out)
}
const T = load('src/shared/types.ts', 'types')
const M = load('src/main/mcpControl.ts', 'control')
const S = load('src/shared/mcpSafety.ts', 'safety')

const calls = []
const ok = message => ({ success: true, message })
M.initControlLayer({
  engineOps: {
    install: async (link, opts) => { calls.push(['install', link, opts]); return link === 'owner/unknown' ? { success: false, error: 'No engine card recognises owner/unknown.', message: '' } : ok('Installed.') },
    remove: async (e, scope) => { calls.push(['remove', e, scope]); return ok('Removed.') },
    setMode: async (e, mode) => { calls.push(['mode', e, mode]); return ok('Mode set.') },
    setTracking: async (id, tracked) => { calls.push(['track', id, tracked]); return id === 'b3' ? { success: false, error: 'It has changes of its own.', message: '' } : ok('Done.') }
  },
  listBackends: async () => [
    { id: 'b1', displayName: 'llama.cpp [cuda] (b9000)', backendKey: 'llama.cpp', version: 'b9000', name: 'b9000' },
    { id: 'b2', displayName: 'llama.cpp [vulkan] (b9000)', backendKey: 'llama.cpp', version: 'b9000', name: 'b9000' },
    { id: 'b3', displayName: 'Strata (v1)', backendKey: 'Strata', version: 'v1', name: 'v1' }
  ],
  folderOps: async (kind, action, p) => {
    calls.push(['folder', kind, action, p])
    return p === '/missing' ? { success: false, error: '/missing is not an existing folder.', folders: [], main: '' } : { success: true, folders: ['/default', '/a'], main: '/a' }
  }
})
const rejects = async (fn, re) => { try { await fn(); return false } catch (e) { return re.test(String(e.message)) } }

;(async () => {
  check('both tools are registered', ['engine', 'folder'].every(n => M.TOOL_DEFS.some(t => t.name === n)))
  check('both tools are known to Settings', T.MCP_TOOL_IDS.includes('engine') && T.MCP_TOOL_IDS.includes('folder'))
  check('both start switched off', T.MCP_TOOLS_OFF_BY_DEFAULT.includes('engine') && T.MCP_TOOLS_OFF_BY_DEFAULT.includes('folder'))
  check('no other tool starts off', T.MCP_TOOLS_OFF_BY_DEFAULT.length === 2)

  // engine
  check('install passes the link and the optional type and mode on', await (async () => {
    const r = await M.toolEngine({ action: 'install', engine: 'https://github.com/owner/repo', type: 'cuda', mode: 'build' })
    const c = calls.pop()
    return r.ok && c[0] === 'install' && c[1] === 'https://github.com/owner/repo' && c[2].type === 'cuda' && c[2].mode === 'build'
  })())
  check('install with nothing optional passes none, and never installs tools', await (async () => { await M.toolEngine({ action: 'install', engine: 'owner/repo' }); const c = calls.pop(); return c[2].type === undefined && c[2].mode === undefined && c[2].withTools === false })())
  check('withTools is passed on, as a boolean or the text "true"', await (async () => {
    await M.toolEngine({ action: 'install', engine: 'owner/repo', withTools: true }); const a = calls.pop()
    await M.toolEngine({ action: 'install', engine: 'owner/repo', withTools: 'true' }); const b = calls.pop()
    await M.toolEngine({ action: 'install', engine: 'owner/repo', withTools: 'no' }); const c = calls.pop()
    return a[2].withTools === true && b[2].withTools === true && c[2].withTools === false
  })())
  check('folder is passed on trimmed, and left undefined when not given', await (async () => {
    await M.toolEngine({ action: 'install', engine: 'owner/repo', folder: '  /opt/engines  ' }); const a = calls.pop()
    await M.toolEngine({ action: 'install', engine: 'owner/repo' }); const b = calls.pop()
    return a[2].folder === '/opt/engines' && b[2].folder === undefined
  })())
  check('the tool documents folder for install', M.TOOL_DEFS.find(t => t.name === 'engine').params.some(p => p.name === 'folder' && /install only/.test(p.description)))
  check('the tool says withTools installs the toolchain', /withTools/.test(M.TOOL_DEFS.find(t => t.name === 'engine').description) && M.TOOL_DEFS.find(t => t.name === 'engine').params.some(p => p.name === 'withTools'))
  check('an engine no card recognises comes back as a tool error', await rejects(() => M.toolEngine({ action: 'install', engine: 'owner/unknown' }), /No engine card/))
  check('remove needs "from"', await rejects(() => M.toolEngine({ action: 'remove', engine: 'llama.cpp' }), /"from" is required/))
  check('remove refuses an unknown scope', await rejects(() => M.toolEngine({ action: 'remove', engine: 'llama.cpp', from: 'everywhere' }), /"from" is required/))
  for (const scope of ['tracker', 'disk', 'both']) {
    check(`remove from ${scope} is passed on`, await (async () => { await M.toolEngine({ action: 'remove', engine: 'ik_llama.cpp', from: scope }); const c = calls.pop(); return c[0] === 'remove' && c[1] === 'ik_llama.cpp' && c[2] === scope })())
  }
  // track
  check('track passes the engine\'s id and the state on', await (async () => { const r = await M.toolEngine({ action: 'track', engine: 'b1', state: 'manual' }); const c = calls.pop(); return r.ok && c[0] === 'track' && c[1] === 'b1' && c[2] === false })())
  check('track finds an engine by its display name', await (async () => { await M.toolEngine({ action: 'track', engine: 'Strata (v1)', state: 'tracked' }).catch(() => {}); const c = calls.pop(); return c[1] === 'b3' && c[2] === true })())
  check('a name that fits two engines asks for the id', await rejects(() => M.toolEngine({ action: 'track', engine: 'llama.cpp b9000', state: 'tracked' }), /more than one installed engine.*b1.*b2/))
  check('an unknown engine lists the installed ones', await rejects(() => M.toolEngine({ action: 'track', engine: 'nope', state: 'tracked' }), /No installed engine matches.*b1/))
  check('track needs a state', await rejects(() => M.toolEngine({ action: 'track', engine: 'b1' }), /"state" is required/))
  check('track refuses an unknown state', await rejects(() => M.toolEngine({ action: 'track', engine: 'b1', state: 'pinned' }), /"state" is required/))
  check('a refusal from the app comes back as a tool error', await rejects(() => M.toolEngine({ action: 'track', engine: 'b3', state: 'tracked' }), /changes of its own/))
  check('track is documented in the tool', /track/.test(M.TOOL_DEFS.find(t => t.name === 'engine').description) && M.TOOL_DEFS.find(t => t.name === 'engine').params.some(p => p.name === 'state'))
  check('info-engines shows id and tracked state', await (async () => { const r = await M.toolInfoEngines(); return r.backends[0].id === 'b1' && r.backends[0].tracked === false && 'old' in r.backends[0] })())

  check('mode needs a mode', await rejects(() => M.toolEngine({ action: 'mode', engine: 'llama.cpp' }), /"mode" is required/))
  check('mode refuses an unknown mode', await rejects(() => M.toolEngine({ action: 'mode', engine: 'llama.cpp', mode: 'compile' }), /"mode" must be/))
  for (const mode of ['releases-download', 'build']) {
    check(`mode ${mode} is passed on`, await (async () => { await M.toolEngine({ action: 'mode', engine: 'llama.cpp', mode }); const c = calls.pop(); return c[0] === 'mode' && c[2] === mode })())
  }
  check('an unknown action is refused', await rejects(() => M.toolEngine({ action: 'upgrade', engine: 'x' }), /"action" must be/))
  check('an engine is required', await rejects(() => M.toolEngine({ action: 'install', engine: ' ' }), /"engine" is required/))

  // folder
  for (const [type, action] of [['models', 'add'], ['engines', 'add'], ['models', 'delete'], ['engines', 'star']]) {
    check(`folder ${type} ${action} is passed on`, await (async () => { const r = await M.toolFolder({ type, action, path: '/a' }); const c = calls.pop(); return r.ok && c[1] === type && c[2] === action && c[3] === '/a' && r.main === '/a' })())
  }
  check('list needs no path', await (async () => { const r = await M.toolFolder({ type: 'models', action: 'list' }); calls.pop(); return r.folders.length === 2 })())
  check('a failure comes back as a tool error', await rejects(() => M.toolFolder({ type: 'models', action: 'add', path: '/missing' }), /not an existing folder/))
  check('an unknown folder type is refused', await rejects(() => M.toolFolder({ type: 'checkpoints', action: 'list' }), /"type" must be/))
  check('an unknown folder action is refused', await rejects(() => M.toolFolder({ type: 'models', action: 'move' }), /"action" must be/))

  // safety presets
  const base = { restrictEditToMcpMade: false, tools: Object.fromEntries(T.MCP_TOOL_IDS.map(id => [id, true])), maxBenchmarkHistory: 5 }
  base.tools.engine = false; base.tools.folder = false
  check('the default settings are the Standard preset', S.detectSafetyPreset(base) === 'standard')
  const prot = S.applySafetyPreset(base, 'protected')
  check('Protected: edits only for MCP-made Templates, engine and folder tools off', prot.restrictEditToMcpMade === true && prot.tools.engine === false && prot.tools.folder === false && S.detectSafetyPreset(prot) === 'protected')
  const full = S.applySafetyPreset(base, 'full')
  check('Full Access: any Template, engine and folder tools on', full.restrictEditToMcpMade === false && full.tools.engine === true && full.tools.folder === true && S.detectSafetyPreset(full) === 'full')
  check('Standard from Full Access switches the tools off again', (x => x.tools.engine === false && x.tools.folder === false && x.restrictEditToMcpMade === false)(S.applySafetyPreset(full, 'standard')))
  check('a preset leaves every other tool switch alone', (() => { const t = { ...base, tools: { ...base.tools, benchmark: false } }; const r = S.applySafetyPreset(t, 'full'); return r.tools.benchmark === false && r.tools['info-models'] === true && r.maxBenchmarkHistory === 5 })())
  check('settings that match no preset are custom', S.detectSafetyPreset({ ...base, restrictEditToMcpMade: true, tools: { ...base.tools, engine: true } }) === null)
  check('every preset has a label and a description', ['protected', 'standard', 'full'].every(p => S.SAFETY_PRESET_LABELS[p] && S.SAFETY_PRESET_DESCRIPTIONS[p]))

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
