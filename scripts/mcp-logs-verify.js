// Verifies the `logs` MCP tool, the log sources it shares with the Logs view, the main-process
// log store, and the history mode of the `benchmark` tool.
//
//   node scripts/mcp-logs-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-logs-'))
function load(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron', 'systeminformation'] })
  return require(out)
}
const T = load('src/shared/types.ts', 'types')
const L = load('src/shared/logSources.ts', 'sources')
const Store = load('src/main/logStore.ts', 'store')
const M = load('src/main/mcpControl.ts', 'control')
const rejects = async (fn, re) => { try { await fn(); return false } catch (e) { return re.test(String(e.message)) } }

// Source ids as the app writes them.
const MODEL = 'tpl-1', STOPPED = 'tpl-2'
const BUILD = 'build:tr-llama:cuda', INSTALL = 'build:tr-strata:install', HARNESS = 'build:claude-code:harness'
const TOOLS = 'build:tools', UPDATE = 'build:app:update'

;(async () => {
  // classification and listing
  check('kinds by id', L.logSourceKind(MODEL) === 'model' && L.logSourceKind(BUILD) === 'engine' && L.logSourceKind(INSTALL) === 'engine' && L.logSourceKind(HARNESS) === 'harness' && L.logSourceKind(TOOLS) === 'other' && L.logSourceKind(UPDATE) === 'other')
  const lines = [
    { id: MODEL, name: 'Qwen' }, { id: BUILD, name: 'Build: llama.cpp (cuda)' }, { id: HARNESS, name: 'Harness: Claude Code' },
    { id: BUILD, name: 'x' }, { id: STOPPED, name: 'Old model' }, { id: INSTALL, name: 'Install: Strata' }
  ]
  const listed = L.listLogSources(lines, [{ id: MODEL, name: 'Qwen' }, { id: STOPPED, name: 'Renamed' }, { id: 'tpl-3', name: 'Starting' }], [MODEL, 'tpl-3'])
  check('sources are listed in first-logged order, then running models with no lines', JSON.stringify(listed.map(s => s.id)) === JSON.stringify([MODEL, BUILD, HARNESS, STOPPED, INSTALL, 'tpl-3']) && listed[1].name === 'Build: llama.cpp (cuda)')
  check('a stopped model stays listed, under its current name', listed.find(s => s.id === STOPPED)?.name === 'Renamed')
  check('categories keep their own kind', listed.filter(s => L.sourceInCategory(s, 'engines')).map(s => s.id).join() === [BUILD, INSTALL].join() && listed.filter(s => L.sourceInCategory(s, 'harnesses')).map(s => s.id).join() === HARNESS)
  check('takeLines from end, from beginning, and without n', L.takeLines([1, 2, 3, 4], 2, 'end').join() === '3,4' && L.takeLines([1, 2, 3, 4], 2, 'beginning').join() === '1,2' && L.takeLines([1, 2], undefined, 'end').length === 2 && L.takeLines([1, 2], 9, 'end').length === 2)

  // store
  Store.clearLogStore()
  for (let i = 0; i < L.LOG_LINES_PER_SOURCE + 700; i++) Store.recordLog({ id: BUILD, name: 'b', stream: 'stdout', line: `n${i}`, ts: i })
  Store.recordLog({ id: MODEL, name: 'Qwen', stream: 'app', line: 'hello', ts: 1 })
  check('a source keeps its last LOG_LINES_PER_SOURCE lines', Store.logsOfSource(BUILD).length === L.LOG_LINES_PER_SOURCE && Store.logsOfSource(BUILD)[0].line === 'n700')
  check('everything comes back in arrival order', (a => a[a.length - 1].id === MODEL && a.every((l, i) => i === 0 || l.seq > a[i - 1].seq))(Store.allLogs()))
  Store.clearLogStore()
  check('clearing empties the store', Store.allLogs().length === 0)

  // logs tool, with a hand-made log
  let t = 1000
  const log = []
  const add = (id, name, stream, line) => log.push({ id, name, stream, line, ts: (t += 1000), seq: log.length + 1 })
  add(BUILD, 'Build: llama.cpp (cuda)', 'app', 'Build started')
  add(HARNESS, 'Harness: Claude Code', 'app', 'Installing')
  add(MODEL, 'Qwen', 'stdout', 'loading\n')
  add(BUILD, 'Build: llama.cpp (cuda)', 'stdout', 'cmake ...')
  add(INSTALL, 'Install: Strata', 'app', 'Cloning')
  add(HARNESS, 'Harness: Claude Code', 'stdout', 'done')
  add(STOPPED, 'Old model', 'stderr', 'crashed')
  add(BUILD, 'Build: llama.cpp (cuda)', 'app', 'Build finished')
  M.initControlLayer({
    readLogs: () => log,
    listTemplates: () => [{ id: MODEL, name: 'Qwen' }, { id: STOPPED, name: 'Old model' }],
    isRunning: id => ({ running: id === MODEL })
  })
  check('the tool is registered and known to Settings', M.TOOL_DEFS.some(d => d.name === 'logs') && T.MCP_TOOL_IDS.includes('logs') && !T.MCP_TOOL_IDS.includes('display-benchmark'))
  check('logs is on by default', !T.MCP_TOOLS_OFF_BY_DEFAULT.includes('logs'))

  const list = await M.toolLogs({ action: 'list' })
  check('list gives id, name, kind and line count of every source in the menu', list.sources.length === 5 && list.sources.some(s => s.id === STOPPED) && list.sources[0].id === BUILD && list.sources.find(s => s.id === BUILD).lines === 3 && list.sources.find(s => s.id === HARNESS).kind === 'harness')
  check('list engines is only the engine sources', (await M.toolLogs({ action: 'list', category: 'engines' })).sources.map(s => s.id).join() === [BUILD, INSTALL].join())
  check('list harnesses is only the harness sources', (await M.toolLogs({ action: 'list', category: 'harnesses' })).sources.map(s => s.id).join() === HARNESS)

  const all = await M.toolLogs({ action: 'read' })
  check('read with nothing else is everything, in arrival order, with the source name', all.view === 'everything' && all.totalLines === 8 && all.returned === 8 && all.log.split('\n')[0].endsWith('[app] [Build: llama.cpp (cuda)] Build started') && all.log.split('\n')[2].endsWith('[stdout] [Qwen] loading'))
  check('a line ends without the newline the engine printed', !/\n\n/.test(all.log))
  const last2 = await M.toolLogs({ action: 'read', lines: 2 })
  check('lines takes the newest n by default', last2.returned === 2 && last2.log.endsWith('Build finished') && last2.log.includes('crashed'))
  const first2 = await M.toolLogs({ action: 'read', lines: 2, from: 'beginning' })
  check('from beginning takes the oldest n', first2.log.split('\n').length === 2 && first2.log.includes('Build started') && first2.log.includes('Installing'))
  check('lines accepts the text of a number', (await M.toolLogs({ action: 'read', lines: '3' })).returned === 3)

  const eng = await M.toolLogs({ action: 'read', category: 'engines' })
  check('read engines lists each engine source with its lines together', eng.view === 'engines' && eng.sources.map(s => s.id).join() === [BUILD, INSTALL].join() && eng.sources[0].log.split('\n').length === 3 && !eng.sources[0].log.includes('Claude'))
  check('inside a category the lines carry no source name', !/\[Build: llama/.test(eng.sources[0].log))
  const har = await M.toolLogs({ action: 'read', category: 'harnesses', lines: 1 })
  check('lines limits each source of a category', har.sources.length === 1 && har.sources[0].returned === 1 && har.sources[0].totalLines === 2 && har.sources[0].log.endsWith('done'))

  const one = await M.toolLogs({ action: 'read', source: BUILD })
  check('source by id gives only that source', one.view === 'source' && one.totalLines === 3 && one.source.kind === 'engine' && !one.log.includes('Cloning'))
  check('source by name works, in any case', (await M.toolLogs({ action: 'read', source: 'harness: claude code' })).totalLines === 2)
  check('a stopped model can be read by name', (await M.toolLogs({ action: 'read', source: 'Old model' })).log.endsWith('crashed'))
  check('source wins over category', (await M.toolLogs({ action: 'read', source: MODEL, category: 'engines' })).source.id === MODEL)
  check('an unknown source lists the ones with logs', await rejects(() => M.toolLogs({ action: 'read', source: 'nope' }), /No log source "nope".*build:tr-llama:cuda/))
  check('bad arguments are refused', await rejects(() => M.toolLogs({ action: 'tail' }), /"action" must be/) && await rejects(() => M.toolLogs({ action: 'list', category: 'models' }), /"category" must be/) && await rejects(() => M.toolLogs({ action: 'read', from: 'middle' }), /"from" must be/) && await rejects(() => M.toolLogs({ action: 'read', lines: 0 }), /"lines" must be/))
  check('lines is capped', (await M.toolLogs({ action: 'read', lines: 999999 })).returned === 8)

  // benchmark history
  const run = (tag, ranAt, args) => ({ tag, ranAt, results: [{ tps: ranAt }], measurementConditions: 'm', paramsSnapshot: args })
  const tpl = { id: 'x', name: 'T', args: { '--ctx-size': 8192 }, benchmarkHistory: [run('d', 4, { '--ctx-size': 8192 }), run('c', 3, { '--ctx-size': 4096 }), run('b', 2, { '--ctx-size': 8192 }), run('a', 1, { '--ctx-size': 2048, '--flash-attn': 'on' })] }
  M.initControlLayer({ listTemplates: () => [tpl, { id: 'e', name: 'Empty', args: {} }] })
  const tags = r => r.benchmarks.map(b => b.tag).join()
  const h = args => M.toolBenchmarkOrHistory({ template: 'T', ...args })
  check('a number is the last n runs, newest first', tags(await h({ history: 2 })) === 'd,c' && tags(await h({ history: '2' })) === 'd,c')
  check('"last n" is the newest n and "last" alone one run', tags(await h({ history: 'last 3' })) === 'd,c,b' && tags(await h({ history: 'last' })) === 'd')
  check('"first n" is the oldest n, listed newest first, and "first" alone the oldest run', tags(await h({ history: 'first 2' })) === 'b,a' && tags(await h({ history: 'first' })) === 'a')
  check('more than exist returns what exists', tags(await h({ history: 99 })) === 'd,c,b,a')
  check('a tag picks that run without history', tags(await h({ tag: 'c' })) === 'c' && tags(await h({ tag: ['a', 'd'] })) === 'd,a')
  const diff = await h({ history: 4 })
  check('diff is the default: same, or only what differed (with the value it had then)', diff.mode === 'diff' && diff.benchmarks[0].parameters === 'same launch parameters' && JSON.stringify(diff.benchmarks[1].parameters) === '{"--ctx-size":4096}' && JSON.stringify(diff.benchmarks[3].parameters) === '{"--ctx-size":2048,"--flash-attn":"on"}')
  check('full gives the whole snapshot of a run that differs', JSON.stringify((await h({ history: 'first', mode: 'full' })).benchmarks[0].parameters) === '{"--ctx-size":2048,"--flash-attn":"on"}')
  check('bad history values are refused', await rejects(() => h({ history: 'newest ones' }), /"history" must be/) && await rejects(() => h({ history: 0 }), /"history" must be/) && await rejects(() => h({ history: 'last 0' }), /"history" must be/))
  check('a bad mode is refused', await rejects(() => h({ history: 1, mode: 'tiny' }), /"mode" must be/))
  check('a Template with no runs says so', (await M.toolBenchmarkOrHistory({ template: 'Empty', history: 1 })).benchmarks.length === 0)
  const def = M.TOOL_DEFS.find(d => d.name === 'benchmark')
  check('benchmark documents history, mode and tag', ['history', 'mode', 'tag'].every(n => def.params.some(p => p.name === n)) && !M.TOOL_DEFS.some(d => d.name === 'display-benchmark'))

  // every line reaches the Logs view through the one helper that also stores it
  const ipc = fs.readFileSync(path.join(root, 'src/main/ipc.ts'), 'utf8')
  check("ipc.ts sends 'server-log' in one place only", (ipc.match(/send\('server-log'/g) || []).length === 1 && /function sendServerLog[\s\S]{0,200}recordLog\(entry\)/.test(ipc))

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
