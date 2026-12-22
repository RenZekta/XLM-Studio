// Verifies the reading of Ares's /metrics for the Performance view: Ares counts tokens live
// but gives time as histograms fed once when a request ends, so the four counters the monitor
// charts from are made to move together, once per finished request.
//
//   node scripts/ares-metrics-verify.js

const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ares-metrics-'))
let failed = 0
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps

function bundle(entry, name, alias) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', ...(alias ? { alias } : {}) })
  return require(out)
}
const stub = path.join(tmp, 'electron-stub.js')
fs.writeFileSync(stub, 'module.exports = { BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null }, ipcMain: { handle() {} }, dialog: {} }\n')
const A = bundle('src/shared/aresMetrics.ts', 'ares')
const P = bundle('src/main/perfMonitor.ts', 'perf', { electron: stub })

// What Ares answers on GET /metrics, in its own format (counters, gauges, histograms).
function exposition(o) {
  const c = { prompt: 0, generated: 0, sequences: 0, loaded: 1, cancelled: 0, finished: 0, reqN: 0, reqSum: 0, ttftN: 0, ttftSum: 0, promptN: 0, promptSum: 0, ...o }
  if (!c.loaded) return '# HELP ares_model_loaded Whether the model is loaded\n# TYPE ares_model_loaded gauge\nares_model_loaded 0\n'
  const hist = (name, n, sum) => `# TYPE ${name} histogram\n${name}_bucket{le="0.025"} 0\n${name}_bucket{le="+Inf"} ${n}\n${name}_sum ${sum}\n${name}_count ${n}\n`
  return [
    '# TYPE ares_model_loaded gauge\nares_model_loaded 1\n',
    `# TYPE ares_prompt_tokens_total counter\nares_prompt_tokens_total ${c.prompt}\n`,
    `# TYPE ares_generated_tokens_total counter\nares_generated_tokens_total ${c.generated}\n`,
    `# TYPE ares_sequences gauge\nares_sequences ${c.sequences}\n`,
    `# TYPE ares_requests_cancelled_total counter\nares_requests_cancelled_total ${c.cancelled}\n`,
    `# TYPE ares_requests_finished_total counter\nares_requests_finished_total ${c.finished}\n`,
    hist('ares_request_queue_seconds', c.promptN, 0),
    hist('ares_request_prompt_seconds', c.promptN, c.promptSum),
    hist('ares_time_to_first_token_seconds', c.ttftN, c.ttftSum),
    hist('ares_time_per_output_token_seconds', c.ttftN, 0.01),
    hist('ares_request_seconds', c.reqN, c.reqSum)
  ].join('')
}

// What the monitor does with the four counters: a point whenever both tokens and seconds moved.
function monitor() {
  let last = { pt: 0, ps: 0, gt: 0, gs: 0 }
  let state = null
  const points = { gen: [], prefill: [] }
  return {
    points,
    poll(o) {
      const raw = P.parsePrometheusMetrics(exposition(o))
      const r = A.syncAresMetrics(raw, state)
      state = r.state
      const m = r.metrics
      const now = { pt: m['llamacpp:prompt_tokens_total'], ps: m['llamacpp:prompt_seconds_total'], gt: m['llamacpp:tokens_predicted_total'], gs: m['llamacpp:tokens_predicted_seconds_total'] }
      if (now.gt - last.gt > 0 && now.gs - last.gs > 0) points.gen.push((now.gt - last.gt) / (now.gs - last.gs))
      if (now.pt - last.pt > 0 && now.ps - last.ps > 0) points.prefill.push((now.pt - last.pt) / (now.ps - last.ps))
      last = now
      return m
    }
  }
}

// ----- the real exposition format is read -----
{
  const raw = P.parsePrometheusMetrics(exposition({ prompt: 500, generated: 301, reqN: 1, reqSum: 3.4, ttftN: 1, ttftSum: 0.4, promptN: 1, promptSum: 0.35 }))
  check('the counters, gauges and histogram sums and counts are read from the real format', raw.ares_prompt_tokens_total === 500 && raw.ares_generated_tokens_total === 301 && raw.ares_sequences === 0 && raw.ares_request_seconds_sum === 3.4 && raw.ares_request_seconds_count === 1 && raw.ares_time_to_first_token_seconds_sum === 0.4)
}

// ----- one request, polled while it runs and after it ends -----
{
  const m = monitor()
  m.poll({})
  m.poll({ prompt: 500, generated: 120, sequences: 1 })
  check('nothing is charted while a request runs', m.points.gen.length === 0 && m.points.prefill.length === 0)
  m.poll({ prompt: 500, generated: 301, sequences: 0, finished: 1, reqN: 1, reqSum: 3.4, ttftN: 1, ttftSum: 0.4, promptN: 1, promptSum: 0.35 })
  check('a finished request gives one generation point: its tokens after the first over the time after the first', m.points.gen.length === 1 && near(m.points.gen[0], 300 / 3.0), JSON.stringify(m.points.gen))
  check('and one prefill point: its prompt tokens over the prompt time', m.points.prefill.length === 1 && near(m.points.prefill[0], 500 / 0.35, 0.5), JSON.stringify(m.points.prefill))
  m.poll({ prompt: 500, generated: 301, finished: 1, reqN: 1, reqSum: 3.4, ttftN: 1, ttftSum: 0.4, promptN: 1, promptSum: 0.35 })
  check('polling an idle server adds nothing', m.points.gen.length === 1 && m.points.prefill.length === 1)
  m.poll({ prompt: 1500, generated: 701, finished: 2, reqN: 2, reqSum: 3.4 + 8.0, ttftN: 2, ttftSum: 0.4 + 1.0, promptN: 2, promptSum: 0.35 + 0.9 })
  check('the next request is a point of its own', m.points.gen.length === 2 && near(m.points.gen[1], 399 / 7.0) && m.points.prefill.length === 2 && near(m.points.prefill[1], 1000 / 0.9, 0.5), JSON.stringify(m.points))
}

// ----- a server that was already in use when monitoring began -----
{
  const m = monitor()
  m.poll({ prompt: 90000, generated: 40000, finished: 300, reqN: 300, reqSum: 4000, ttftN: 300, ttftSum: 200, promptN: 300, promptSum: 150 })
  check('the first poll is a baseline, not a spike of everything served before', m.points.gen.length === 0 && m.points.prefill.length === 0)
}

// ----- a request that ends while another runs: the window waits for the server to be idle -----
{
  const m = monitor()
  m.poll({})
  m.poll({ prompt: 300, generated: 150, sequences: 1, finished: 1, reqN: 1, reqSum: 2.2, ttftN: 2, ttftSum: 0.5 + 0.3, promptN: 1, promptSum: 0.2 })
  check('while another request still runs, nothing is charted (its tokens are counted, its time is not)', m.points.gen.length === 0 && m.points.prefill.length === 0)
  m.poll({ prompt: 700, generated: 450, sequences: 0, finished: 2, reqN: 2, reqSum: 2.2 + 5.0, ttftN: 2, ttftSum: 0.8, promptN: 2, promptSum: 0.2 + 0.4 })
  check('once idle, both are charted together as the average of what ran', m.points.gen.length === 1 && near(m.points.gen[0], (450 - 2) / ((2.2 + 5.0) - 0.8)) && m.points.prefill.length === 1 && near(m.points.prefill[0], 700 / 0.6, 0.5), JSON.stringify(m.points))
}

// ----- cancelled requests: tokens counted, nothing observed -----
{
  const m = monitor()
  m.poll({})
  m.poll({ prompt: 400, generated: 900, sequences: 1 })
  m.poll({ prompt: 400, generated: 900, cancelled: 1 })
  check('a cancelled request is not charted', m.points.gen.length === 0 && m.points.prefill.length === 0)
  m.poll({ prompt: 400, generated: 900, cancelled: 1 })
  m.poll({ prompt: 900, generated: 1201, cancelled: 1, finished: 1, reqN: 1, reqSum: 2.5, ttftN: 1, ttftSum: 0.8, promptN: 1, promptSum: 0.4 })
  check('the request after a cancelled one is charted from its own tokens and time only', m.points.gen.length === 1 && near(m.points.gen[0], 300 / 1.7, 0.05) && m.points.prefill.length === 1 && near(m.points.prefill[0], 500 / 0.4, 0.5), JSON.stringify(m.points))
}
{
  const m = monitor()
  m.poll({})
  m.poll({ prompt: 400, generated: 900, sequences: 1 })
  m.poll({ prompt: 400, generated: 900, cancelled: 1, sequences: 0, finished: 1, reqN: 1, reqSum: 2.0, ttftN: 1, ttftSum: 0.5, promptN: 1, promptSum: 0.3 })
  check('a window that holds a cancelled request and a finished one is dropped whole', m.points.gen.length === 0 && m.points.prefill.length === 0)
}

// ----- monitoring that starts while a request runs -----
{
  const m = monitor()
  m.poll({ prompt: 300, generated: 50, sequences: 1 })
  m.poll({ prompt: 300, generated: 140, sequences: 1 })
  m.poll({ prompt: 300, generated: 301, sequences: 0, finished: 1, reqN: 1, reqSum: 3.4, ttftN: 1, ttftSum: 0.4, promptN: 1, promptSum: 0.35 })
  check('a request that was already running is not charted from part of its tokens', m.points.gen.length === 0 && m.points.prefill.length === 0, JSON.stringify(m.points))
  m.poll({ prompt: 800, generated: 602, finished: 2, reqN: 2, reqSum: 3.4 + 4.0, ttftN: 2, ttftSum: 0.4 + 0.5, promptN: 2, promptSum: 0.35 + 0.4 })
  check('the next request is charted', m.points.gen.length === 1 && near(m.points.gen[0], 300 / 3.5, 0.05) && m.points.prefill.length === 1, JSON.stringify(m.points))
}

// ----- a model that is loaded again, or not loaded -----
{
  const m = monitor()
  m.poll({})
  m.poll({ prompt: 500, generated: 301, finished: 1, reqN: 1, reqSum: 3.4, ttftN: 1, ttftSum: 0.4, promptN: 1, promptSum: 0.35 })
  const before = m.points.gen.length
  const unloaded = m.poll({ loaded: 0 })
  check('a model that is not loaded changes nothing and is not a fault', unloaded['llamacpp:tokens_predicted_total'] === 300 && m.points.gen.length === before)
  m.poll({})
  m.poll({ prompt: 200, generated: 101, finished: 1, reqN: 1, reqSum: 1.5, ttftN: 1, ttftSum: 0.2, promptN: 1, promptSum: 0.1 })
  check('after it loads again (counters start over) the next request is charted correctly', m.points.gen.length === before + 1 && near(m.points.gen[before], 100 / 1.3) && m.points.prefill.length === 2 && near(m.points.prefill[1], 2000, 1), JSON.stringify(m.points))
}

// ----- engines that do not report their queue time, and one-token replies -----
{
  const m = monitor()
  m.poll({})
  m.poll({ prompt: 500, generated: 301, finished: 1, reqN: 1, reqSum: 3.4, ttftN: 1, ttftSum: 0.4, promptN: 0, promptSum: 0 })
  check('without prompt histograms the generation is still charted and the prefill is not', m.points.gen.length === 1 && m.points.prefill.length === 0)
  const one = monitor()
  one.poll({})
  one.poll({ prompt: 20, generated: 1, finished: 1, reqN: 1, reqSum: 0.2, ttftN: 1, ttftSum: 0.2, promptN: 1, promptSum: 0.15 })
  check('a reply of one token has no generation speed and the prompt still counts', one.points.gen.length === 0 && one.points.prefill.length === 1)
}

// ----- shape of the output -----
{
  const r = A.syncAresMetrics({ ares_model_loaded: 0 }, null)
  check('with nothing known, zeros are handed on and no state is made', r.state === null && r.metrics['llamacpp:prompt_tokens_total'] === 0)
  const keys = Object.keys(A.syncAresMetrics(P.parsePrometheusMetrics(exposition({})), null).metrics).sort().join()
  check('only the four counters of the monitor are made', keys === 'llamacpp:prompt_seconds_total,llamacpp:prompt_tokens_total,llamacpp:tokens_predicted_seconds_total,llamacpp:tokens_predicted_total', keys)
}

// ----- the card -----
{
  const card = JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards/ares.json'), 'utf8'))
  check('the Ares card serves /metrics in the ares format', card.launch.metrics.path === '/metrics' && card.launch.metrics.format === 'ares')
  const C = bundle('src/shared/engineCard.ts', 'card')
  const v = C.validateEngineCard(card, { builtin: true })
  check('and the card validates', !!v.card && v.errors.length === 0, JSON.stringify(v.errors))
  const bad = JSON.parse(JSON.stringify(card)); bad.launch.metrics.format = 'ares2'
  check('an unknown metrics format is refused', C.validateEngineCard(bad).errors.some(e => /launch\.metrics\.format/.test(e)))
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
