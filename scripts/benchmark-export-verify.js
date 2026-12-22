// Verifies the benchmark export: the Markdown table, the saved document, the file name, and the way a
// saved file is put on the clipboard (text/uri-list, plus GNOME's format on Linux, falling back to the list alone).
//
//   node scripts/benchmark-export-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-export-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
  return require(out)
}
const M = bundle('src/shared/benchmarkMarkdown.ts', 'md')
const F = bundle('src/main/fileClipboard.ts', 'clip')

const rows = [
  { prompt: 'Write a haiku about | pipes\nand newlines', kind: 'cold', ttftMs: 1234, totalMs: 5678, tokensPredicted: 120, genTps: 45.3, promptTokens: 18, promptTps: 210.5 },
  { prompt: 'x'.repeat(200), kind: 'warm', ttftMs: 80, totalMs: 2500, tokensPredicted: 100, genTps: 47.1 }
]

;(async () => {
  const table = M.benchmarkTable(rows).split('\n')
  check('the table has a header, an alignment line and a line per result', table.length === 4 && table[0] === '| Prompt | Run | Read (tok) | Read (t/s) | First token (s) | Written (tok) | Write (t/s) | Total (s) |')
  check('numbers are right-aligned, text left-aligned', table[1] === '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  check('a result row carries the numbers as the app table shows them (seconds with two decimals, - for a missing one)', table[2].endsWith('| cold | 18 | 210.5 | 1.23 | 120 | 45.3 | 5.68 |') && table[3].endsWith('| warm | - | - | 0.08 | 100 | 47.1 | 2.50 |'), table.slice(2).join('\n'))
  check('a pipe in a prompt cannot end its cell, a newline cannot end its row', table[2].startsWith('| Write a haiku about \\| pipes and newlines |'), table[2])
  check('a long prompt is cut to one short cell', table[3].split(' | ')[0].length <= 2 + 48 && /\.\.\. *$/.test(table[3].split(' | ')[0].trim()) || table[3].startsWith('| ' + 'x'.repeat(45) + '... |'), table[3].slice(0, 70))
  check('every row has as many cells as the header', table.every(l => l.replace(/\\\|/g, '').split('|').length === 10))
  check('no results is a header only, never a crash', M.benchmarkTable([]).split('\n').length === 2)

  const doc = M.benchmarkDocument(rows, { template: 'Qwen4 | fast', ranAt: Date.UTC(2026, 11, 19, 14, 5), conditions: 'Measured with nothing else running.', error: 'out of memory' })
  check('the document has a title with the Template, the date, the table, what stopped it and the conditions', /^# Benchmark: Qwen4 \| fast\n\nRun on 2026-12-19 14:05 UTC\.\n\n\| Prompt/.test(doc) && /Stopped early: out of memory/.test(doc) && /Measured with nothing else running\.\n$/.test(doc), doc.slice(0, 120))
  check('without details the document is a title and the table', M.benchmarkDocument(rows).startsWith('# Benchmark\n\n| Prompt'))
  check('the file name has the Template and the day and nothing a file system refuses', M.benchmarkFileName('My: model/v2 *', Date.UTC(2026, 11, 19)) === 'My- model-v2 - benchmark 2026-12-19.md' && M.benchmarkFileName(undefined, Date.UTC(2026, 0, 2)) === 'benchmark benchmark 2026-01-02.md' && M.benchmarkFileName('..hidden', 0).startsWith('hidden benchmark'))

  // ----- the clipboard -----
  const pu = require('url').pathToFileURL
  const linux = F.fileClipboardAttempts('/home/me/My Docs/a b.md', 'linux')
  const uri = pu('/home/me/My Docs/a b.md').href
  check('the file goes on the clipboard as an RFC 2483 list: a file:// URI, encoded, ended by CRLF', linux[linux.length - 1]['text/uri-list'] === `${uri}\r\n` && uri === 'file:///home/me/My%20Docs/a%20b.md')
  check('on Linux GNOME\'s own format is offered with the list first, the list alone is the fallback', linux.length === 2 && Object.keys(linux[0]).length === 2 && linux[0]['electron application/osclipboard;format="x-special/gnome-copied-files"'] === `copy\n${uri}` && Object.keys(linux[1]).join() === 'text/uri-list')
  check('on Windows and macOS the list alone is written', ['win32', 'darwin'].every(p => { const a = F.fileClipboardAttempts('/x/a.md', p); return a.length === 1 && Object.keys(a[0]).join() === 'text/uri-list' }))

  const written = []
  const okClip = { write: async items => { written.push(items) } }
  let r = await F.copyFileToClipboard('/x/a.md', okClip, e => ({ e }), 'linux')
  check('the first attempt is the one written when the clipboard takes it', r.ok && written.length === 1 && Object.keys(written[0][0].e).length === 2)
  written.length = 0
  let calls = 0
  const pickyClip = { write: async items => { calls++; if (Object.keys(items[0].e).length > 1) throw new Error('unknown format'); written.push(items) } }
  r = await F.copyFileToClipboard('/x/a.md', pickyClip, e => ({ e }), 'linux')
  check('a clipboard that refuses the raw format gets the list alone', r.ok && calls === 2 && Object.keys(written[0][0].e).join() === 'text/uri-list')
  r = await F.copyFileToClipboard('/x/a.md', { write: async () => { throw new Error('no clipboard') } }, e => e, 'linux')
  check('when nothing works it says why instead of throwing', !r.ok && r.error === 'no clipboard')

  // ----- the source -----
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')
  const ipc = read('src/main/ipc.ts')
  check('the save handler writes the file and then puts that file on the clipboard', /ipcMain\.handle\('save-benchmark-markdown'/.test(ipc) && /copyFileToClipboard\(r\.filePath, clipboard, entries => new ClipboardItem\(entries\)\)/.test(ipc) && /extensions: \['md'\]/.test(ipc))
  check('the file name cannot carry a folder and an empty text is refused', /replace\(\/\[\\\\\/\]\/g, '-'\)/.test(ipc) && /There is nothing to save/.test(ipc))
  check('the renderer reaches it through the preload', /saveBenchmarkMarkdown: \(markdown: string, fileName: string\) => ipcRenderer\.invoke\('save-benchmark-markdown'/.test(read('src/preload/index.ts')) && /saveBenchmarkMarkdown/.test(read('src/renderer/src/env.d.ts')))
  const exp = read('src/renderer/src/components/BenchmarkExport.tsx')
  check('two buttons: copy as Markdown (the table) and save as .md (the document)', /Copy as Markdown/.test(exp) && /Save as \.md/.test(exp) && /writeText\(benchmarkTable\(results\)\)/.test(exp) && /benchmarkDocument\(results/.test(exp))
  check('they are under the table of a run and under each run of the history', /<BenchmarkExport /.test(read('src/renderer/src/components/BenchmarkDialog.tsx')) && /<BenchmarkExport /.test(read('src/renderer/src/components/BenchmarkHistoryDialog.tsx')))
  check('the note says the file is on the clipboard and Ctrl+V pastes it', /Ctrl\+V pastes it/.test(exp))

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
})()
