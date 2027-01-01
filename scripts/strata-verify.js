// Verifies the Strata integration: the pure TS modules (argv builder, memory
// estimator, verdict, GGUF header reader, line assembler) and, when a Strata
// clone is available, that the constants and flags we mirror still match it.
//
//   node scripts/strata-verify.js [path/to/Strata]
//
// The clone path may also come from STRATA_DIR. Without one, the checks that
// need Strata's own files are skipped.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
const strataClone = process.argv[2] || process.env.STRATA_DIR || ''
// Strata 0.2.16 keeps its sources in terminal/; older clones keep them at the root.
const strataDir = strataClone && fs.existsSync(path.join(strataClone, 'terminal', 'setup.py')) ? path.join(strataClone, 'terminal') : strataClone
const hasStrata = strataDir && fs.existsSync(path.join(strataDir, 'setup.py'))
// strata_control/<name>.py of the clone, as the catalog and the family tags read it.
const readModule = (name) => { try { return fs.readFileSync(path.join(strataDir, 'strata_control', `${name}.py`), 'utf8') } catch { return null } }

let failed = 0
const tasks = []
function check(name, ok, extra) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
  if (!ok) failed++
}
function skip(name) { console.log(`SKIP  ${name} (no Strata clone)`) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-verify-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
  return require(out)
}
const S = bundle('src/shared/strata.ts', 'strata')
const G = bundle('src/main/ggufTensors.ts', 'gguf')
const L = bundle('src/main/lineAssembler.ts', 'lines')
const E = bundle('src/shared/engines.ts', 'engines')
const EC = bundle('src/shared/engineCard.ts', 'engine-card')
const C = bundle('src/main/strataCatalog.ts', 'catalog')
const DM = bundle('src/main/strataDrafting.ts', 'drafting')
const CL = bundle('src/main/strataCleanup.ts', 'cleanup')
const SM = bundle('src/shared/strataMemory.ts', 'strataMemory')

// -- engine registry ---------------------------------------------------------
check('engineOf defaults legacy records to llama.cpp and keeps unknown ids', E.engineOf({}) === 'llama.cpp' && E.engineOf(undefined) === 'llama.cpp' && E.engineOf('bogus') === 'bogus')
check('engineOf resolves strata', E.engineOf({ engine: 'strata' }) === 'strata')
check('strata is the only model-specific engine', E.modelSpecificEngines().map(e => e.id).join() === 'strata')
const nativeStrataCard = EC.validateEngineCard(JSON.parse(fs.readFileSync(path.join(root, 'resources/engine-cards/strata.json'), 'utf8')), { native: true }).card
check('Strata declares slot checkpoint save and restore', nativeStrataCard?.checkpoints?.enable?.arg === '--slot-save-path' && nativeStrataCard.checkpoints.save.path === '/slots/0?action=save' && nativeStrataCard.checkpoints.restore.path === '/slots/0?action=restore')
check('Strata owns the checkpoint path flag', S.STRATA_OWN_FLAGS.has('--slot-save-path') && S.STRATA_CUSTOM_RESERVED.has('--slot-save-path'))
check('Strata filters a custom checkpoint path from launch arguments', (() => {
  const built = S.buildStrataArgv({ ggufDir: '/models/qwen', family: 'qwen4', model: 'iq3_s', port: 8080, args: { '--slot-save-path': '/tmp/other' } })
  return !('error' in built) && !built.argv.includes('--slot-save-path')
})())

// -- renderer-side engine/backend resolution ---------------------------------
const R = bundle('src/renderer/src/utils/engineBackends.ts', 'resolver')
const mk = (id, key, type, engine, name) => ({ id, name: name || id, displayName: key + ' ' + (type || ''), backendKey: key, backendType: type, version: 'v1', path: '/' + id, exe: 'x', hasCommands: false, rootDir: '/', engine })
const builds = [
  mk('a', 'llama.cpp', 'cuda-12.4'), mk('b', 'llama.cpp', 'vulkan'), mk('c', 'beellama', 'cuda-12.4'),
  mk('s1', 'Strata', null, 'strata', 'Strata'), mk('s2', 'strata-fork', null, 'strata', 'Strata')
]
{
  const active = builds[0]
  check('llama global selection is the active backend', R.globalBackendOf('llama.cpp', builds, active, {}).id === 'a')
  check('strata global defaults to the first strata install', R.globalBackendOf('strata', builds, active, {}).id === 's1')
  check('strata global follows the per-engine selection', R.globalBackendOf('strata', builds, active, { strata: { backendKey: 'strata-fork' } }).id === 's2')
  check('an active llama backend never leaks into another engine', R.globalBackendOf('strata', builds, active, {}).engine === 'strata')
  check('pin by repo and backend picks that build', R.resolveEngineBackend('llama.cpp', { backendKey: 'llama.cpp', backendType: 'vulkan' }, builds, active, {}).id === 'b')
  check('a stale pinned version falls back to the same repo and backend',
    R.resolveEngineBackend('llama.cpp', { backendKey: 'beellama', backendType: 'cuda-12.4', backendVersion: 'gone' }, builds, active, {}).id === 'c')
  check('an unknown pinned repo falls back to the global selection', R.resolveEngineBackend('llama.cpp', { backendKey: 'removed' }, builds, active, {}).id === 'a')
  check('a pin never selects another engine\'s install', R.resolveEngineBackend('strata', { backendKey: 'llama.cpp' }, builds, active, {}).engine === 'strata')
  check('no pin follows the global selection', R.resolveEngineBackend('strata', null, builds, active, { strata: { backendKey: 'strata-fork' } }).id === 's2')
  const known = { strata: { kind: 'known' } }, layout = { strata: { kind: 'layout' } }, no = { strata: { kind: 'no' } }
  check('auto picks strata for a known or same-layout file when installed',
    R.autoEngineFor(known, builds) === 'strata' && R.autoEngineFor(layout, builds) === 'strata')
  check('auto stays on llama.cpp for untested, unknown or unvalidated files',
    R.autoEngineFor({ strata: { kind: 'untested' } }, builds) === 'llama.cpp' && R.autoEngineFor(no, builds) === 'llama.cpp' && R.autoEngineFor(undefined, builds) === 'llama.cpp')
  const noStrata = builds.filter(b => b.engine !== 'strata')
  check('auto falls back to llama.cpp when strata is not installed, and reports it missing',
    R.autoEngineFor(known, noStrata) === 'llama.cpp' && R.missingEngineFor(known, noStrata) === 'strata' && R.missingEngineFor(known, builds) === null)
}

// -- strata metrics -----------------------------------------------------------
const M = bundle('src/main/strataMetrics.ts', 'metrics')
{
  const m = M.parseStrataMetrics(JSON.stringify({ totals: { prompt_tokens: 1000, reused: 400, prompt_ms: 2000, output_tokens: 50, decode_ms: 5000 } }))
  check('metrics: cached prompt tokens are excluded and ms become seconds',
    m['llamacpp:prompt_tokens_total'] === 600 && m['llamacpp:prompt_seconds_total'] === 2 && m['llamacpp:tokens_predicted_total'] === 50 && m['llamacpp:tokens_predicted_seconds_total'] === 5, JSON.stringify(m))
  check('metrics: junk and missing totals are rejected', M.parseStrataMetrics('not json') === null && M.parseStrataMetrics('{}') === null)
  check('metrics: reused above prompt never goes negative', M.parseStrataMetrics(JSON.stringify({ totals: { prompt_tokens: 1, reused: 5 } }))['llamacpp:prompt_tokens_total'] === 0)
  const ev = l => JSON.stringify(M.parseStrataLogLine(l))
  check('log: prompt progress with the position reached', ev('[strata] reading the prompt: 248,944 of 248,949 tokens, 1 s so far') === JSON.stringify({ kind: 'prompt', read: 248944, total: 248949, elapsed: 1 }))
  check('log: prompt progress before any position is known', ev('[strata] reading the prompt: 242,819 tokens, 32 s so far') === JSON.stringify({ kind: 'prompt', read: null, total: 242819, elapsed: 32 }))
  check('log: end of a request with its speed', ev('[strata] done: 1483 tokens in 39 s (44.9 tok/s) (stop, cancel=False), expert cache 68.8% hit (+15.2% of the routed experts over PCIe)') === JSON.stringify({ kind: 'done', tokens: 1483, tps: 44.9 }))
  check('log: end of a request without a speed', ev('[strata] done: 1 tokens in 0 s (no speed) (length, cancel=False)') === JSON.stringify({ kind: 'done', tokens: 1, tps: null }))
  check('log: other lines are ignored', M.parseStrataLogLine('[strata] thinking: 1003 of budget 24576 (max 32768) tokens, 44.8 tok/s, 28 s') === null && M.parseStrataLogLine('ready: http://127.0.0.1:8080/v1') === null)
}

// -- defaults and Common flags ------------------------------------------------
{
  const d = S.strataDefaults({ variant: 'IQ3_S', family: 'qwen', vramTotalGb: 24, ramTotalGb: 64 })
  check('defaults show the real values, not placeholders', d['--kv'] === 'int8' && d['--parallel'] === 1 && d['--draft-vocab'] === 'cjk' && d['--host'] === '127.0.0.1' &&
    d['--vram-reserve-mib'] === 700 && d['--vision'] === undefined && d['--low-ram'] === 'auto' && d['--model'] === 'IQ3_S' && d['--family'] === 'qwen')
  check('the drafter defaults to Auto, Strata\'s own choice', d['--drafter'] === 'auto')
  check('defaults for the selects setup keeps or decides itself', d['--mtp'] === 'on' && d['--cuda'] === 'auto' && d['--source'] === 'auto' && d['--image-gpu-policy'] === 'auto' && d['--image-native'] === 'off' && d['--images'] === undefined && d['--image-quant'] === undefined)
  check('rope defaults follow the context (yarn only beyond the trained 262144)',
    S.strataDefaults({ variant: 'IQ3_S', vramTotalGb: 24, ramTotalGb: 64, context: 262144 })['--rope-scaling'] === 'none' &&
    S.strataDefaults({ variant: 'IQ3_S', vramTotalGb: 24, ramTotalGb: 64, context: 524288 })['--rope-scaling'] === 'yarn' &&
    S.strataDefaults({ variant: 'IQ3_S', vramTotalGb: 24, ramTotalGb: 64, context: 524288 })['--rope-scale'] === 2)
  {
    const base = { variant: 'UD-Q4_K_XL', family: 'qwen4-35b-a3b', vramTotalGb: 24, ramTotalGb: 64 }
    const at = (context, nativeContext) => S.strataDefaults({ ...base, context, nativeContext })
    check('rope defaults follow the model\'s own context: none up to 1 048 576, then yarn with the ratio',
      at(1048576, 1048576)['--rope-scaling'] === 'none' && at(1048576, 1048576)['--rope-scale'] === 1 &&
      at(2097152, 1048576)['--rope-scaling'] === 'yarn' && at(2097152, 1048576)['--rope-scale'] === 2 && at(524288, 1048576)['--rope-scaling'] === 'none')
    check('without a native context in the file setup\'s 262144 is used', at(524288, null)['--rope-scale'] === 2 && at(524288, undefined)['--rope-scaling'] === 'yarn')
  }
  {
    const w = { source: 'gguf', denseBytes: 24e9 + 11520258240, expertBytes: 0, pleBytes: 11520258240 }
    const big = SM.estimateStrataMemoryFor({ family: 'qwen4-35b-a3b', variant: 'UD-Q4_K_XL', weights: w, context: 131072, kv: 'int8', vision: 'none', vramGb: 32, ramGb: 64 })
    check('Qwen4 GGUF gets its own estimate, not the Flash-Next variant table', big && big.kind === 'qwen4' && big.mode === 'resident' && Math.abs(big.pleGib - 10.73) < 0.01)
    check('Qwen4 without the PLE size in the cache gets no estimate yet', SM.estimateStrataMemoryFor({ family: 'qwen4-35b-a3b', variant: 'UD-Q4_K_XL', weights: { ...w, pleBytes: undefined }, context: 8192, vision: 'none', vramGb: 24, ramGb: 64 }) === null)
    {
      // A 15 GB trunk with a 39 GB BF16 table: the table is read from the drive when RAM cannot hold it.
      const huge = { source: 'gguf', denseBytes: 15e9 + 39e9, expertBytes: 0, pleBytes: 39e9 }
      const est = (vramGb, ramGb, weights = huge) => SM.estimateStrataMemoryFor({ family: 'qwen4-35b-a3b', variant: 'UD-Q4_K_XL', weights, context: 131072, kv: 'int8', vision: 'none', vramGb, ramGb })
      const disk = est(24, 32)
      check('Qwen4: a table that does not fit RAM is read from the drive, left out of the RAM need and no shortage', disk.pleOnDisk === true && disk.fitsRam === true && disk.mode === 'drive' && Math.abs(disk.ramNeedGb - 6) < 0.01 && Math.abs(disk.pleGib - 36.32) < 0.01, JSON.stringify(disk))
      const held = est(24, 64)
      check('Qwen4: a table that fits RAM is still counted there', held.pleOnDisk === false && held.mode === 'resident' && held.ramNeedGb > 36, JSON.stringify(held))
      const short = est(8, 12)
      check('Qwen4: a shortage of the rest (spill from the card plus the OS reserve) still warns, with the table counted', short.pleOnDisk === false && short.fitsRam === false && short.mode === 'drive' && short.ramNeedGb > 40, JSON.stringify(short))
      check('Qwen4: without a RAM figure nothing is said to be read from the drive', est(24, 0).pleOnDisk === false)
    }
    const fp = S.summarizeStrataTensors('x', [{ name: 'per_layer_token_embd.weight', type: 'IQ4_NL', bytes: 100 }, { name: 'blk.0.ffn_up_exps.weight', type: 'Q4_K', bytes: 50 }, { name: 'output.weight', type: 'Q6_K', bytes: 7 }])
    check('the PLE table is counted apart from the experts and the rest', fp.pleBytes === 100 && fp.bytes === 157 && S.strataWeightsFromFingerprint(fp).pleBytes === 100)
  }
  {
    const w = (args, family) => S.strataLaunchWarnings(args, family).join(' | ')
    check('Qwen4 and Ling flags warn on another family and stay quiet on their own',
      /Qwen4-35B-A3B/.test(w({ '--effort': 'low' }, 'qwen')) && w({ '--effort': 'low', '--ple': 'q8' }, 'qwen4-35b-a3b') === '' &&
      /Ling-3.2-Air/.test(w({ '--tier': 'B' }, 'qwen4-35b-a3b')) && w({ '--tier': 'B', '--cpu-coexec': 4 }, 'ling-3.2-air') === '' &&
      w({ '--thinking': 'on' }, 'ling-3.2-air') === '' && /Thinking/.test(w({ '--thinking': 'on' }, 'qwen')) && w({ '--effort': 'low' }, '') === '')
  }
  {
    const fam = { 'qwen4-35b-a3b': ['Compact', 'UD-Q4_K_XL', 'UD-Q4_K_XL-v2'], unsloth: ['UD-Q4_K_XL'] }
    const v = S.strataVerdictByName('/models/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf', fam)
    check('a file named like a family\'s variant gets that family and variant', v && v.kind === 'known' && v.family === 'qwen4-35b-a3b' && v.model === 'UD-Q4_K_XL')
    check('the shard suffix and the longest variant are taken into account', S.strataVerdictByName('Qwen4-35B-A3B-UD-Q4_K_XL-v2.gguf', fam).model === 'UD-Q4_K_XL-v2')
    const base = { detail: 'x' }
    const keep = ['unverified', 'untested', 'layout', 'no'].every(k => { const r = S.strataVerdictWithName({ ...base, kind: k, family: k === 'layout' ? 'unsloth' : undefined }, 'Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf', fam); return r.kind === 'known' && r.family === 'qwen4-35b-a3b' && r.model === 'UD-Q4_K_XL' })
    check('the name beats an untested, layout, unverified or no answer of the table', keep)
    check('an exact table match keeps its own family, and an unmatched name keeps the table\'s answer',
      S.strataVerdictWithName({ ...base, kind: 'known', family: 'unsloth', model: 'UD-Q4_K_XL' }, 'Qwen4-35B-A3B-UD-Q4_K_XL.gguf', fam).family === 'unsloth' &&
      S.strataVerdictWithName({ ...base, kind: 'untested' }, 'custom-merge.gguf', fam).kind === 'untested')
    check('a name that matches no family and variant gets no verdict', S.strataVerdictByName('Qwen4-35B-A3B-mmproj-BF16.gguf', fam) === null && S.strataVerdictByName('other-UD-Q4_K_XL.gguf', fam) === null)
  }
  check('image tokens default depends on where the encoder runs', S.strataDefaults({ vramTotalGb: 24, ramTotalGb: 64, vision: 'cpu' })['--vision-tokens'] === 300 && d['--vision-tokens'] === 1024)
  check('the resident budget default exists only for the Unsloth variants', S.strataDefaults({ variant: 'UD-IQ4_XS', vramTotalGb: 24, ramTotalGb: 64 })['--resident-budget-gib'] === 47 && d['--resident-budget-gib'] === undefined)
  {
    const sch = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'strata.json'), 'utf8')).params
    const spec = sch.categories.find(c => c.name === 'Speculative Decoding')
    const common = sch.categories.flatMap(c => c.commands.filter(p => p.common && !p.internal).map(p => p.arg))
    check('Speculative Decoding is in the Common view whole, as in llama.cpp mode', !!spec && spec.commands.length > 0 && spec.commands.every(p => common.includes(p.arg)) && common.includes('--drafter') && common.includes('--mtp'))
    check('Common keeps its flags, and leaves out Server, image, setup and the other Full-only ones', ['--context', '--kv', '--parallel', '--low-ram', '--vision'].every(f => common.includes(f)) &&
      !['--host', '--api-key', '--images', '--calibrate', '--replicas', '--cuda', '--gpu-roles', '--resident-budget-gib'].some(f => common.includes(f)))
  }
}

// -- argv builder ------------------------------------------------------------
const base = { ggufDir: 'A:\\m', port: 1234, family: 'coder', model: 'IQ1_M', args: {} }
let r = S.buildStrataArgv(base)
check('argv has identity flags and sticky resets', r.argv && r.argv.join(' ') ===
  '--yes --no-browser --family coder --model IQ1_M --gguf-dir A:\\m --port 1234 --parallel 1 --draft-vocab cjk --mtp on', r.argv && r.argv.join(' '))
r = S.buildStrataArgv({ ...base, args: { '--context': 65536, '--kv': 'q4_0', '--parallel': 3, '--vision': '', '--low-ram': null, '__lastPreset': 'quick', '--flag-on': true, '--flag-off': false } })
const joined = r.argv.join(' ')
check('argv carries set flags, skips empty/internal/false', joined.includes('--context 65536') && joined.includes('--kv q4_0') && joined.includes('--parallel 3') &&
  !joined.includes('--low-ram') && !joined.includes('__lastPreset') && joined.includes('--flag-on') && !joined.includes('--flag-off'), joined)
check('explicit parallel replaces the sticky reset', (joined.match(/--parallel/g) || []).length === 1)
check('Automatic image input sends nothing (setup\'s own default)', !joined.includes('--vision') && !r.argv.join(' ').includes('--vision'), joined)
for (const v of ['yes', 'no', 'cpu', 'gpu']) {
  const j = S.buildStrataArgv({ ...base, args: { '--vision': v } }).argv.join(' ')
  check(`an explicit --vision ${v} is sent once`, (j.match(/--vision/g) || []).length === 1 && j.includes(`--vision ${v}`), j)
}
check('the editor default for image input is the empty (Automatic) choice', !('--vision' in S.strataDefaults({ variant: 'IQ3_S', family: 'qwen', vramTotalGb: 12, ramTotalGb: 32 })))
check('Automatic picks the encoder like setup: CPU under 24 GB, GPU from 24 GB, text only on no',
  S.strataVisionReader(undefined, 12) === 'cpu' && S.strataVisionReader('', 23) === 'cpu' && S.strataVisionReader('yes', 24) === 'gpu' &&
  S.strataVisionReader(undefined, 0) === 'gpu' && S.strataVisionReader('no', 48) === 'none' && S.strataVisionReader('cpu', 48) === 'cpu' && S.strataVisionReader('gpu', 8) === 'gpu')
{
  // Custom Arguments go last, so a typed value wins; the flags the builder writes itself and the actions are dropped.
  const typed = '--foo bar --family evil --port 1 --setup --kv int8 --custom-label x --lora "a b.gguf" 2'
  const c = S.buildStrataArgv({ ...base, args: { '__customArgs': typed, '--kv': 'q4_0' } })
  const tail = c.argv.slice(c.argv.indexOf('--foo'))
  check('Custom Arguments are appended last, as typed', c.argv.indexOf('--foo') > c.argv.indexOf('q4_0') && tail.join(' ') === '--foo bar --kv int8 --lora a b.gguf 2', tail.join(' '))
  check('Custom Arguments leave out the flags the builder writes and the actions', !c.argv.includes('evil') && !c.argv.includes('--setup') && c.argv.filter(a => a === '--family').length === 1 && c.argv.filter(a => a === '--port').length === 1 && !c.argv.includes('x'))
  check('without Custom Arguments the command is unchanged', S.buildStrataArgv({ ...base, args: { '__customArgs': '  ' } }).argv.join(' ') === S.buildStrataArgv(base).argv.join(' '))
}
r = S.buildStrataArgv({ ...base, host: '0.0.0.0', apiKey: 'k1', dataDir: 'D:\\data', args: { '--host': '127.0.0.1' } })
check('overrides win for host/api-key and data dir is passed', r.argv.join(' ').includes('--host 0.0.0.0') && !r.argv.join(' ').includes('127.0.0.1') &&
  r.argv.join(' ').includes('--api-key k1') && r.argv.join(' ').includes('--data-dir D:\\data'))
check('template family/model args beat detected values', S.buildStrataArgv({ ...base, args: { '--family': 'qwen', '--model': 'IQ3_S' } }).argv.join(' ').includes('--family qwen --model IQ3_S'))
check('missing family is an error', 'error' in S.buildStrataArgv({ ...base, family: null, model: null }))
{
  const j = S.buildStrataArgv({ ...base, args: { '--drafter': 'dflash2' } }).argv.join(' ')
  check('an explicit drafter is sent once, and nothing is sent for it when left out', (j.match(/--drafter/g) || []).length === 1 && j.includes('--drafter dflash2') &&
    !S.buildStrataArgv(base).argv.join(' ').includes('--drafter'), j)
  const W = S.strataDrafterWarning
  check('no drafter warning for Auto, MTP or Off, or for DFlash2 on a supported family, however many requests',
    W(undefined, 'qwen') === '' && W('mtp', 'coder') === '' && W('off', 'nvfp4') === '' && W('dflash2', 'qwen') === '' && W('dflash2', 'unsloth') === '' && W('dflash2', 'gyro') === '' && W('dflash2', '') === '')
  check('DFlash2 on a family it was not made for is warned about', /supports only/.test(W('dflash2', 'coder')) && /supports only/.test(W('dflash2', 'nvfp4')))
}
{
  const argvOf = args => S.buildStrataArgv({ ...base, args }).argv
  const j2 = a => argvOf(a).join(' ')
  check('MTP off replaces the sticky MTP reset, once', (j2({ '--mtp': 'off' }).match(/--mtp/g) || []).length === 1 && j2({ '--mtp': 'off' }).includes('--mtp off') && j2({}).includes('--mtp on'))
  // Switches go out bare, values go out beside their flag, an unset or false one goes out not at all.
  const v = j2({ '--replica-profile': true, '--calibrate': true, '--no-remote-expert-opt': true, '--build': false, '--replicas': 2, '--gpu-roles': '1=main,0=helper', '--cuda': 12, '--models-dir': 'D:\\m', '--images': 'qwen-image', '--image-quant': 'Q6_K' })
  check('new flags are sent as setup takes them', ['--replica-profile --calibrate', '--replicas 2', '--gpu-roles 1=main,0=helper', '--cuda 12', '--models-dir D:\\m', '--images qwen-image', '--image-quant Q6_K'].every(x => v.includes(x)) && !v.includes('--build'), v)
  check('an unset image or storage choice sends nothing', !/--images|--image-|--models-dir|--source|--cuda|--replicas|--gpu-roles/.test(j2({ '--images': '', '--image-quant': null })))
  // One-shot actions and the data-folder rewriters never reach setup, even from a stored Template.
  const bad = j2({ '--setup': true, '--no-start': true, '--check': true, '--update': true, '--rollback-engine': true, '--inspect': 'x.gguf', '--prepare-pack': 'p', '--browser': true, '--move-data': true, '--set-default-data-dir': true, '--yes': 'no', '--port': 1, '--gguf-dir': 'evil' })
  check('actions and XLM-owned flags in a Template never reach setup', !/--setup|--no-start|--check|--update|--rollback|--inspect|--prepare-pack|--browser|--move-data|--set-default|--yes no|--port 1 |evil/.test(bad), bad)
  const P = bundle('src/shared/importCommand.ts', 'importcommand').parseStrataCommand
  const imp = P('START-HERE.bat --setup --yes --no-start --family qwen --model IQ3_S --gpus 0,1 --replica-profile --calibrate --mtp off --cuda 12 --move-data --data-dir D:\\d --inspect a.gguf --images qwen-image')
  check('a pasted command keeps Template flags (switches too) and sets aside the rest', imp.args['--replica-profile'] === true && imp.args['--calibrate'] === true && imp.args['--mtp'] === 'off' && imp.args['--cuda'] === 12 &&
    imp.args['--gpus'] === '0,1' && imp.args['--images'] === 'qwen-image' && imp.args['--family'] === 'qwen' &&
    ['--setup', '--yes', '--no-start', '--move-data', '--data-dir', '--inspect'].every(f => imp.ignored.includes(f)) &&
    !['--setup', '--no-start', '--move-data', '--inspect', '--data-dir', '--yes'].some(f => f in imp.args), JSON.stringify(imp))
  const WL = S.strataLaunchWarnings
  check('no warning for a plain Template', WL({}, 'qwen').length === 0 && WL({ '--gpu-roles': '1=main,0=helper' }, 'qwen').length === 0 && WL({ '--gpus': '0,1', '--replicas': 2, '--layer-split': 'auto' }, 'qwen').length === 0 &&
    WL({ '--images': 'qwen-image', '--image-quant': 'Q6_K' }, 'qwen').length === 0)
  check('GPU Roles with GPUs or Single GPU is warned about as a launch that stops', /GPU Roles cannot be combined/.test(WL({ '--gpu-roles': '1=main', '--gpus': '0,1' }, 'qwen').join()) && /GPU Roles cannot be combined/.test(WL({ '--gpu-roles': '1=main', '--gpu': 0 }, 'qwen').join()))
  check('Replicas and Replica Profile conflicts are warned about', /Layer Split would apply/.test(WL({ '--replicas': 2, '--layer-split': '3,1' }, 'qwen').join()) &&
    /override Replica Profile/.test(WL({ '--replica-profile': true, '--replicas': 2 }, 'qwen').join()) && /override Replica Profile/.test(WL({ '--replica-profile': true, '--layer-split': '3,1' }, 'qwen').join()) &&
    WL({ '--replica-profile': true }, 'qwen').length === 0)
  check('image options without Image Generation are warned about', /no effect unless Image Generation/.test(WL({ '--image-backend': 'cpu' }, 'qwen').join()) && /no effect unless/.test(WL({ '--images': 'no', '--image-native': 'on' }, 'qwen').join()))
  check('a named MTP beside MTP Draft Layer Off is warned about; DFlash2, Auto and Off are not', /MTP Draft Layer Off is ignored/.test(WL({ '--drafter': 'mtp', '--mtp': 'off' }, 'qwen').join()) &&
    WL({ '--drafter': 'dflash2', '--mtp': 'off' }, 'qwen').length === 0 && WL({ '--drafter': 'auto', '--mtp': 'off' }, 'qwen').length === 0 && WL({ '--drafter': 'off', '--mtp': 'off' }, 'qwen').length === 0 && WL({ '--mtp': 'off' }, 'qwen').length === 0)
}
{
  // setup is sent --drafter only as dflash2.
  const sp = DM.splitDrafter
  check('splitDrafter: setup is sent --drafter only for DFlash2, and the choice is read either way',
    sp(['--yes', '--drafter', 'dflash2', '--port', '1']).argv.join(' ') === '--yes --drafter dflash2 --port 1' && sp(['--drafter', 'dflash2']).mode === 'dflash2' &&
    sp(['--yes', '--drafter', 'mtp', '--port', '1']).argv.join(' ') === '--yes --port 1' && sp(['--drafter', 'mtp']).mode === 'mtp' &&
    sp(['--yes', '--drafter', 'off', '--mtp', 'on']).argv.join(' ') === '--yes --mtp on' && sp(['--drafter', 'off']).mode === 'off' &&
    sp(['--drafter', 'auto', '--x', '1']).argv.join(' ') === '--x 1' && sp(['--x', '1']).mode === 'auto' && sp(['--x', '1']).argv.join(' ') === '--x 1' &&
    sp(['--drafter', 'DFlash2']).mode === 'dflash2' && sp(['--drafter', 'nonsense', '--x', '1']).mode === 'auto' && sp(['--x', '--drafter']).argv.join(' ') === '--x' && sp(['--x', '--drafter']).mode === 'auto')
  const cfg = JSON.stringify({ exe: 'x', args: ['--mtp', 'D:/mtp/rt'], mtp: true, parallel: 1, draft_vocab: 'cjk' }, null, 1)
  const w1 = DM.withDrafting(cfg, 'dflash2')
  const back = JSON.parse(w1.text)
  check('withDrafting saves the choice and keeps every other key', w1.changed && w1.previous === 'auto' && back.drafting === 'dflash2' && back.parallel === 1 && back.draft_vocab === 'cjk' && back.args.join() === '--mtp,D:/mtp/rt' && /^\{\n \"/.test(w1.text))
  check('withDrafting changes nothing when the file already says so (so it is not rewritten each launch)', DM.withDrafting(w1.text, 'dflash2').changed === false && DM.withDrafting(cfg, 'auto').changed === false &&
    DM.withDrafting(JSON.stringify({ drafting: 'DFlash2' }), 'dflash2').changed === false)
  check('withDrafting puts a saved choice back to Auto, and reads a file with a BOM', DM.withDrafting(w1.text, 'auto').changed === true && JSON.parse(DM.withDrafting(w1.text, 'auto').text).drafting === 'auto' && DM.withDrafting('\uFEFF' + cfg, 'mtp').changed === true)
  check('splitDrafter reads dfly2 and never sends it to setup; the retired dspark reads as Auto', sp(['--x', '--drafter', 'dfly2', '--y']).mode === 'dfly2' && sp(['--x', '--drafter', 'dspark']).mode === 'auto' &&
    sp(['--x', '--drafter', 'dfly2', '--y']).argv.join(' ') === '--x --y' && sp(['--drafter', 'dspark']).argv.length === 0 && sp(['--drafter', 'dflash2']).argv.join(' ') === '--drafter dflash2')
  check('withDrafting saves dfly2 and off for the Hy4 and Inkling configs', (() => {
    const c = JSON.stringify({ drafting: 'dfly2', parallel: 1 })
    const off = DM.withDrafting(c, 'off')
    return off.changed && off.previous === 'dfly2' && JSON.parse(off.text).drafting === 'off' && DM.withDrafting(off.text, 'dfly2').changed && DM.withDrafting(c, 'dfly2').changed === false &&
      JSON.parse(DM.withDrafting(JSON.stringify({ drafting: 'dfly2' }), 'off').text).drafting === 'off'
  })())
  check('withDrafting gives up on a file that is not a JSON object', DM.withDrafting('not json', 'mtp') === null && DM.withDrafting('[1]', 'mtp') === null && DM.withDrafting('null', 'mtp') === null)
  const tg = { qwen: '', unsloth: 'unsloth-', gyro: 'gyro-' }
  check('the run config is strata-<family tag><model>.json, lower case, and unknown families have none',
    DM.runConfigPath('/c', tg, 'unsloth', 'UD-IQ2_XS').replace(/\\/g, '/') === '/c/strata-unsloth-ud-iq2_xs.json' && DM.runConfigPath('/c', tg, 'qwen', 'IQ3_S').replace(/\\/g, '/') === '/c/strata-iq3_s.json' &&
    DM.runConfigPath('/c', tg, 'nope', 'X') === null && DM.runConfigPath('/c', tg, 'qwen', '') === null)
  check('the pack check runs strata.py from the clone, for DFlash2 only when it is needed', DM.draftingFetchArgv('/c', '/c/strata-a.json', '/d').join(' ') === '/c/strata.py drafting fetch --if-needed --mode dflash2 --config /c/strata-a.json --data-dir /d' ||
    DM.draftingFetchArgv('/c', '/c/strata-a.json', '/d').join(' ').replace(/\\/g, '/') === '/c/strata.py drafting fetch --if-needed --mode dflash2 --config /c/strata-a.json --data-dir /d')
}
const q = S.buildStrataQuickBaseline({ contextLength: 262144 })
check('quick baseline caps context at 32768 and uses int8', q['--context'] === 32768 && q['--kv'] === 'int8')
check('quick baseline leaves image input on Automatic, like Full Auto', q['--vision'] === undefined && !('--vision' in q) && !('--vision' in S.buildStrataQuickBaseline({ contextLength: 8192 })))
// -- Quick context: the longest one the memory plan allows, up to the model's own ---------------
{
  const plan = (ramGb, vramGb = 24, extra = {}) => ({ family: 'qwen', variant: '', weights: { source: 'gguf', arch: 'qwen3next', denseBytes: 3e9, expertBytes: 50.3e9 }, kv: 'int8', vision: 'none', vramGb, ramGb, ramTotalGb: ramGb, ...extra })
  const ctxOf = (len, p) => SM.strataQuickContext(len, p)
  check('quick context: plenty of memory gives the model\'s own limit', ctxOf(262144, plan(256)) === 262144)
  check('quick context: a limit that is not a menu step is used as is', ctxOf(200000, plan(256)) === 200000)
  const mid = ctxOf(262144, plan(62))
  check('quick context: tight RAM steps down the menu, never past what the plan fits', mid < 262144 && mid >= 8192 && S.STRATA_CONTEXTS.includes(mid) && SM.estimateStrataMemoryFor({ ...plan(62), context: mid }).fitsRam)
  check('quick context: the next step up does not fit', (() => { const up = S.STRATA_CONTEXTS.find(c => c > mid && c <= 262144); return up === undefined || !SM.estimateStrataMemoryFor({ ...plan(62), context: up }).fitsRam })())
  check('quick context: a model shorter than the menu is capped at its own limit', ctxOf(16384, plan(256)) === 16384)
  check('quick context: no plan, no weights or nothing fitting is the flat 32768 cap', ctxOf(262144, null) === 32768 && ctxOf(8192, null) === 8192 && ctxOf(null, null) === 32768 &&
    ctxOf(262144, plan(256, 24, { weights: null })) === 32768 && ctxOf(262144, plan(4)) === 32768)
  check('quick context: an unknown limit is judged against the engine\'s native 262144', ctxOf(null, plan(256)) === 262144)
  check('quick baseline takes a given context over the flat cap', S.buildStrataQuickBaseline({ contextLength: 262144, context: 131072 })['--context'] === 131072 && S.buildStrataQuickBaseline({ contextLength: 262144, family: 'hy4-flash', context: 65536 })['--context'] === 65536)
}

// -- Hy4-Flash and Inkling-2-Mini ---------------------------------------------
{
  const shapeBase = { ggufDir: 'A:\\m', port: 1234, model: 'SQ-64', args: {} }
  check('Hy4 and Inkling get none of the sticky Flash-Next resets, other families still do',
    S.buildStrataArgv({ ...shapeBase, family: 'hy4-flash' }).argv.join(' ') === '--yes --no-browser --family hy4-flash --model SQ-64 --gguf-dir A:\\m --port 1234' &&
    S.buildStrataArgv({ ...shapeBase, family: 'inkling-2-mini', args: { '--parallel': 4 } }).argv.join(' ').endsWith('--port 1234 --parallel 4') &&
    S.buildStrataArgv({ ...shapeBase, family: 'coder' }).argv.join(' ').endsWith('--parallel 1 --draft-vocab cjk --mtp on') &&
    S.buildStrataArgv({ ...shapeBase, family: '', args: { '--family': 'hy4-flash' } }).argv.join(' ').includes('--family hy4-flash') && !S.buildStrataArgv({ ...shapeBase, family: '', args: { '--family': 'hy4-flash' } }).argv.join(' ').includes('--mtp'))
  const dh = S.strataDefaults({ family: 'hy4-flash', variant: 'SQ-64', vramTotalGb: 24, ramTotalGb: 64 })
  const di = S.strataDefaults({ family: 'inkling-2-mini', variant: 'SQ-20', vramTotalGb: 24, ramTotalGb: 64 })
  check('defaults of these families: their own context, none of the Flash-Next-only settings', dh['--context'] === 131072 && di['--context'] === 131072 &&
    ['--kv', '--kv-streaming', '--rope-scaling', '--rope-scale', '--low-ram', '--mtp', '--draft-vocab', '--resident-budget-gib'].every(f => !(f in dh) && !(f in di)) && dh['--drafter'] === 'auto' && dh['--family'] === 'hy4-flash')
  const qs = S.buildStrataQuickBaseline({ contextLength: 262144, family: 'hy4-flash' })
  check('quick baseline of these families is context only', JSON.stringify(qs) === '{"--context":32768}' && S.buildStrataQuickBaseline({ contextLength: 8192, family: 'qwen' })['--kv'] === 'int8')
  const W = (args, fam) => S.strataLaunchWarnings(args, fam)
  check('drafter warnings: a drafter belongs to its family, MTP and DFlash2 mean Auto on these families',
    W({ '--drafter': 'dfly2' }, 'hy4-flash').length === 0 && W({ '--drafter': 'dflash2' }, 'inkling-2-mini').length === 0 && W({ '--drafter': 'dfly2' }, '').length === 0 &&
    W({ '--drafter': 'dfly2' }, 'inkling-2-mini').some(w => w.includes('DFly2') && w.includes('Hy4-Flash')) && ['qwen', 'inkling-2-mini'].every(f => W({ '--drafter': 'dspark' }, f).some(w => w.includes('DSpark') && w.includes('DFlash2'))) &&
    W({ '--drafter': 'dflash2' }, 'hy4-flash').some(w => w.includes('read as Auto')) && W({ '--drafter': 'mtp' }, 'inkling-2-mini').some(w => w.includes('read as Auto')) &&
    W({ '--drafter': 'dflash2' }, 'qwen').length === 0 && W({ '--drafter': 'dflash2' }, 'coder').some(w => w.includes('supports only')))
  check('KV warnings: Hy4 uses none, Inkling takes four, fp8 and k8v8 are Inkling only',
    W({ '--kv': 'int8' }, 'hy4-flash').length === 1 && W({ '--low-ram': 'auto' }, 'hy4-flash').length === 0 && W({ '--low-ram': 'on' }, 'hy4-flash').length === 1 && W({}, 'hy4-flash').length === 0 &&
    W({ '--kv': 'int8' }, 'inkling-2-mini').length === 1 && ['fp16', 'fp8', 'k8v8', 'k8v4'].every(k => W({ '--kv': k }, 'inkling-2-mini').length === 0) &&
    W({ '--kv': 'fp8' }, 'coder').length === 1 && W({ '--kv': 'k8v8' }, 'qwen').length === 1 && W({ '--kv': 'fp8' }, '').length === 0 && W({ '--kv': 'int8' }, 'qwen').length === 0)
}

// -- memory estimator vs the reference formulas -------------------------------
function ref(model, vram, ctx, kv) {
  const arena = S.STRATA_VARIANTS[model].arenaGb
  const kvTok = 13 * (S.STRATA_KV_CELL_BYTES[kv] || 1056)
  return Math.max(0, Math.min(arena, vram - 5 - 1 - Math.max(0, ctx - 32768) * kvTok / 1e9))
}
let worst = 0
for (const model of Object.keys(S.STRATA_VARIANTS)) for (const vram of [8, 12, 16, 24, 32]) for (const ctx of [8192, 32768, 131072, 262144]) for (const kv of ['int8', 'q4_0', 'k8v4']) {
  const e = S.estimateStrataMemory({ variant: model, context: ctx, kv, lowRam: 'on', kvStreaming: 'off', reserveMib: 0, vramGb: vram, ramGb: 64 })
  worst = Math.max(worst, Math.abs(e.expertCacheGb - ref(model, vram, ctx, kv)))
}
check('expert cache matches low_ram_gpu_gb formula', worst < 1e-9, 'max diff ' + worst)
const ram = S.estimateStrataMemory({ variant: 'IQ3_S', context: 262144, kv: 'int8', lowRam: 'off', kvStreaming: 'on', vramGb: 24, ramGb: 128 })
check('IQ3 RAM need matches ctx_ram_need', Math.abs(ram.ramNeedGb - (50.3 + 262144 * 13 * 1056 / 1e9 + 24)) < 1e-9, String(ram.ramNeedGb))
check('low-RAM mode auto-detected when RAM is short', S.estimateStrataMemory({ variant: 'IQ3_S', context: 32768, vramGb: 24, ramGb: 48 }).lowRam === true)
// RAM is counted in GiB and the experts in GB: IQ3_S (50.3 GB = 46.8 GiB) is in low-RAM mode below 56.8 GiB, not 60.3.
check('low-RAM threshold converts the experts to GiB', S.estimateStrataMemory({ variant: 'IQ3_S', context: 32768, vramGb: 24, ramGb: 58 }).lowRam === false &&
  S.estimateStrataMemory({ variant: 'IQ3_S', context: 32768, vramGb: 24, ramGb: 56 }).lowRam === true)
check('low-RAM mode judges installed RAM, not the free amount', S.estimateStrataMemory({ variant: 'IQ3_S', context: 32768, vramGb: 24, ramGb: 20, ramTotalGb: 64 }).lowRam === false)
check('an Unsloth-style file never gets low-RAM mode', S.estimateStrataMemory({ variant: 'Q8_0', context: 32768, vramGb: 24, ramGb: 32, lowRam: 'on' }).lowRam === false &&
  S.estimateStrataMemory({ variant: 'Q8_0', context: 32768, vramGb: 24, ramGb: 32 }).budget === true)
{
  // The table's arena is the routed experts of the file in GB, to 0.1 GB. The one exception is
  // the Coder's IQ1_M, which Strata lists in GiB (23.4 for 25.15 GB); it is named here so that
  // any other entry that drifts fails and so that this one is dropped once Strata fixes it.
  const gibEntries = new Set(['coder/IQ1_M'])
  const fp = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'strata-fingerprints.json'), 'utf8'))
  const off = []
  const usedGib = new Set()
  for (const [key, v] of Object.entries(fp)) {
    const model = key.split('/')[1]
    if (key.startsWith('_') || !S.STRATA_VARIANTS[model]) continue
    const bytes = Object.values(v.expert_bytes).reduce((a, b) => a + b, 0)
    const table = S.STRATA_VARIANTS[model].arenaGb
    if (Math.abs(bytes / 1e9 - table) <= 0.06) continue
    if (gibEntries.has(key) && Math.abs(bytes / 2 ** 30 - table) <= 0.06) usedGib.add(key)
    else off.push(`${key} ${(bytes / 1e9).toFixed(2)} GB vs ${table}`)
  }
  check('variant table arena equals the routed-expert bytes of its fingerprint (Coder IQ1_M in GiB)', off.length === 0 && usedGib.size === gibEntries.size, off.join('; ') || `GiB exceptions that matched: ${[...usedGib]}`)
  const w = { source: 'gguf', arch: 'qwen4exp', denseBytes: 3e9, expertBytes: 50.3e9 }
  const asFile = SM.estimateStrataMemoryFor({ family: 'qwen', variant: 'my-fork-variant', weights: w, context: 32768, vision: 'none', vramGb: 24, ramGb: 64 })
  const asTable = S.estimateStrataMemory({ variant: 'IQ3_S', context: 32768, vramGb: 24, ramGb: 64 })
  // The table's IQ3 variants carry a larger RAM allowance (24 GB) than the 10 GB a file of unknown type gets.
  check('Flash-Next: a variant missing from the table is sized from the file',
    asFile && asFile.source === 'file' && asFile.arenaGb === 50.3 && Math.abs(asFile.expertCacheGb - asTable.expertCacheGb) < 1e-9 && Math.abs(asFile.ramNeedGb - (50.3 + 10)) < 1e-9, JSON.stringify(asFile))
  check('Flash-Next: the table wins for a variant it lists', SM.estimateStrataMemoryFor({ family: 'qwen', variant: 'IQ3_S', weights: { ...w, expertBytes: 1e9 }, context: 32768, vision: 'none', vramGb: 24, ramGb: 64 }).arenaGb === 50.3)
  check('another family that reuses a Flash-Next variant name gets no Flash-Next estimate',
    SM.estimateStrataMemoryFor({ family: 'qwen36', variant: 'UD-Q4_K_XL', weights: w, context: 32768, vision: 'none', vramGb: 24, ramGb: 64 }) === null)
  check('no estimate without a variant in the table or a file of a known family',
    SM.estimateStrataMemoryFor({ family: '', variant: 'nope', weights: w, context: 32768, vision: 'none', vramGb: 24, ramGb: 64 }) === null &&
    SM.estimateStrataMemoryFor({ family: 'qwen', variant: 'nope', weights: null, context: 32768, vision: 'none', vramGb: 24, ramGb: 64 }) === null)
  const pack = { source: 'pack', denseBytes: 5.92e9, expertBytes: 56.04e9 }
  const hy = SM.estimateStrataMemoryFor({ family: 'hy4-flash', weights: pack, context: 131072, vision: 'cpu', vramGb: 24, ramGb: 64 })
  check('Hy4-Flash: a pack is placed across VRAM, RAM and SSD', hy && hy.kind === 'hy4-flash' && Math.abs(hy.expertCacheGb + hy.expertRamGb + hy.ssdGb - 56.04) < 0.02 && hy.arenaGb === 56.04, JSON.stringify(hy))
  check('Hy4-Flash: a GGUF has no estimate', SM.estimateStrataMemoryFor({ family: 'hy4-flash', weights: w, context: 32768, vision: 'none', vramGb: 24, ramGb: 64 }) === null)
  const ink = SM.estimateStrataMemoryFor({ family: 'inkling-2-mini', weights: { source: 'pack', denseBytes: 3.67e9, expertBytes: 15.68e9 }, context: 32768, vision: 'none', vramGb: 24, ramGb: 64, backend: 'cuda' })
  check('Inkling: a pack that fits the card says so', ink && ink.ssdGb === 0 && ink.expertCacheGb === 15.68 && ink.startable === true, JSON.stringify(ink))
  check('Inkling: a pack on a small card spills to RAM, not past it', (e => e && e.expertCacheGb < 15.68 && e.expertRamGb > 0 && e.ssdGb === 0)(
    SM.estimateStrataMemoryFor({ family: 'inkling-2-mini', weights: { source: 'pack', denseBytes: 3.67e9, expertBytes: 15.68e9 }, context: 32768, vision: 'none', vramGb: 8, ramGb: 64, backend: 'cuda' })))
}

// -- line assembler ----------------------------------------------------------
{
  const a = new L.LineAssembler(1000)
  const euro = Buffer.from('cost: \u20ac5\n')
  const out = [...a.push(euro.subarray(0, 8)), ...a.push(euro.subarray(8))]
  check('multi-byte character split across chunks survives', out.join('|') === 'cost: \u20ac5', JSON.stringify(out))
  const b = new L.LineAssembler(1000)
  const lines = [...b.push('a\r\nb\nc', 0), ...b.push('d\n', 0)]
  check('CRLF and partial lines assemble', lines.join('|') === 'a|b|cd', JSON.stringify(lines))
  const c = new L.LineAssembler(1000)
  const got = []
  got.push(...c.push('dl 1%\rdl 2%', 0))
  got.push(...c.push('\rdl 3%', 100))
  got.push(...c.push('\rdl 4%', 1200))
  got.push(...c.push('\rdl 100%\nnext\n', 1300))
  check('progress rewrites are throttled and end on the final state', got.join('|') === 'dl 2%|dl 4%|dl 100%|next', JSON.stringify(got))
}

// -- git install/update helpers -----------------------------------------------
const SE = bundle('src/main/strataEngine.ts', 'engine')

if (process.platform === 'win32' || process.platform === 'linux') {
  const os = process.platform === 'win32' ? 'windows' : 'linux'
  const rootDir = path.join(tmp, 'managed-engines')
  const sdkRoot = path.join(rootDir, '.sdk', 'rocm', `10.2.0-gfx120X-${os}`)
  const files = ['bin/hipcc', 'bin/hipcc.exe', 'lib/llvm/bin/clang', 'lib/llvm/bin/clang++', 'lib/llvm/bin/clang.exe', 'lib/llvm/bin/clang++.exe', 'lib/cmake/hip/hip-config.cmake']
  for (const f of files) {
    const p = path.join(sdkRoot, ...f.split('/'))
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, '')
  }
  fs.writeFileSync(path.join(sdkRoot, '.xlm-rocm.json'), JSON.stringify({ version: '10.2.0', family: 'gfx120X', rootRel: '.', source: 'tarball', os }))
  const env = SE.strataManagedRocmEnv(rootDir, 'gfx120X', { FOO: 'bar' })
  const pathValue = env.PATH || env.Path || ''
  check('Strata gets the managed ROCm toolchain for its GPU family', env.ROCM_PATH === sdkRoot && env.HIP_PATH === sdkRoot && env.FOO === 'bar' && pathValue.split(path.delimiter).includes(path.join(sdkRoot, 'bin')))
  const other = SE.strataManagedRocmEnv(rootDir, 'gfx110X', {})
  check('Strata does not use a ROCm SDK for another GPU family', !other.ROCM_PATH && !other.HIP_PATH)
  const enabled = DM.withSlotSavePath('{"args":["--port","1"],"slot_save_path":"/old"}', '/new')
  const disabled = enabled ? DM.withSlotSavePath(enabled.text, null) : null
  check('Strata run config sets and clears slot_save_path', !!enabled?.changed && JSON.parse(enabled.text).slot_save_path === '/new' && !!disabled?.changed && !('slot_save_path' in JSON.parse(disabled.text)))
  check('Strata run config rejects invalid JSON for checkpoint updates', DM.withSlotSavePath('{', '/new') === null)
  const stripped = SE.withoutStrataServerArg(['--yes', '--slot-save-path', '/tmp/checkpoints', '--port', '1234'], '--slot-save-path')
  const strippedEquals = SE.withoutStrataServerArg(['--yes', '--slot-save-path=/tmp/checkpoints', '--port', '1234'], '--slot-save-path')
  check('setup argv drops the server-only checkpoint flag and its value', stripped.join(' ') === '--yes --port 1234' && strippedEquals.join(' ') === '--yes --port 1234')
}

// -- clone layouts: 0.2.16 moved the sources into terminal/ -------------------
{
  const mk = (base, files) => { for (const f of files) { const p = path.join(base, ...f.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, '') } }
  const oldDir = path.join(tmp, 'layout-old'), newDir = path.join(tmp, 'layout-new'), halfDir = path.join(tmp, 'layout-half')
  mk(oldDir, ['setup.py', 'serve/server.py', 'START-HERE.bat'])
  mk(newDir, ['START-HERE.bat', 'setup.sh', 'terminal/setup.py', 'terminal/serve/server.py', 'terminal/data/gguf_fingerprints.json'])
  mk(halfDir, ['START-HERE.bat', 'terminal/setup.py'])
  check('an older clone is recognised', SE.looksLikeStrataClone(oldDir))
  check('a terminal/ clone is recognised', SE.looksLikeStrataClone(newDir))
  check('a clone with the server missing is not', !SE.looksLikeStrataClone(halfDir))
  check('the source folder of an older clone is the root', SE.strataSourceDir(oldDir) === oldDir)
  check('the source folder of a terminal/ clone is terminal/', SE.strataSourceDir(newDir) === path.join(newDir, 'terminal'))
  check('instances find a terminal/ clone', (() => { const fork = path.join(tmp, 'layout-fork'); fs.mkdirSync(fork); fs.cpSync(newDir, path.join(fork, 'Strata-windows'), { recursive: true }); return SE.gitEngineInstances(fork).length === 1 })())
}
check('compareTags orders numerically', SE.compareTags('v0.1.9', 'v0.1.41') < 0 && SE.compareTags('v1.0', 'v0.9.9') > 0 && SE.compareTags('v0.1.41', '0.1.41') === 0)
check('baseTagOf strips describe suffix', SE.baseTagOf('v0.1.41-12-gabc1234') === 'v0.1.41' && SE.baseTagOf('v0.1.41') === 'v0.1.41' && SE.baseTagOf('abc1234') === null)
check('only GitHub owner/repo slugs make clone URLs', SE.githubCloneUrl('Niko1221/Strata') === 'https://github.com/Niko1221/Strata.git' &&
  SE.githubCloneUrl('--upload-pack=x/y') === null && SE.githubCloneUrl('ext::sh -c x/y') === null && SE.githubCloneUrl('a/b/c') === null)
check('cleanPathArg strips trailing separators', SE.cleanPathArg('A:\\m\\x\\') === 'A:\\m\\x' && SE.cleanPathArg('A:\\') === 'A:\\.' && SE.cleanPathArg('/a/b/') === '/a/b')
{
  const g = SE.resolveStrataData({ mode: 'global', dataDir: null, isolatedDir: null }, '/b')
  const g2 = SE.resolveStrataData({ mode: 'global', dataDir: '/d', isolatedDir: null }, '/b')
  const iso = SE.resolveStrataData({ mode: 'isolated', dataDir: null, isolatedDir: '/iso' }, '/b')
  const cfgVar = process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME'
  check('global data defaults to <backends>/Strata-data with no env change', g.dataDir === path.join('/b', 'Strata-data') && Object.keys(g.env).length === 0 && g2.dataDir === '/d')
  check('isolated data redirects Strata settings into its folder', iso.dataDir === '/iso' && String(iso.env[cfgVar]).startsWith(path.join('/iso')))
}
if (process.platform !== 'win32') {
  const spec = SE.buildStrataSpawn('/clone', ['--yes', '--port', '1234'], { FOO: 'bar' })
  check('posix spawn runs setup.sh via bash with stdin closed and a process group',
    spec.command === 'bash' && spec.args[0] === path.join('/clone', 'setup.sh') && spec.options.detached === true &&
    spec.options.stdio[0] === 'ignore' && spec.options.env.PYTHONUNBUFFERED === '1' && spec.options.env.PYTHONUTF8 === '1' && spec.options.env.FOO === 'bar')
}
{
  // Windows quoting is built from the same function; exercise it by faking the platform.
  const real = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const spec = SE.buildStrataSpawn('C:\\b\\Strata\\Strata', ['--gguf-dir', 'A:\\My Models\\x', '--port', '1234'], {})
  const bad = SE.buildStrataSpawn('C:\\b', ['--gguf-dir', 'A:\\100%\\x'], {})
  Object.defineProperty(process, 'platform', real)
  check('windows spawn quotes every argument for cmd /d /s /c', !('error' in spec) && spec.args[3] === '"' + ['"' + path.join('C:\\b\\Strata\\Strata', 'START-HERE.bat') + '"', '"--gguf-dir"', '"A:\\My Models\\x"', '"--port"', '"1234"'].join(' ') + '"' &&
    spec.options.windowsVerbatimArguments === true, JSON.stringify(spec.args))
  check('windows spawn refuses a percent sign in an argument', 'error' in bad)
}
const { execFileSync: run } = require('child_process')
let haveGit = true
try { run('git', ['--version'], { stdio: 'ignore' }) } catch { haveGit = false }
if (!haveGit) {
  skip('git update policy (git missing)')
} else {
  const g = (cwd, ...a) => run('git', a, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim()
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const sh = (cwd, ...a) => run('git', a, { cwd, env, stdio: 'pipe', encoding: 'utf8' }).trim()
  const origin = path.join(tmp, 'origin.git'), work = path.join(tmp, 'work'), user = path.join(tmp, 'user')
  fs.mkdirSync(origin); sh(origin, 'init', '-q', '--bare', '-b', 'main')
  sh(tmp, 'clone', '-q', origin, work)
  fs.writeFileSync(path.join(work, 'setup.py'), 'v1'); fs.mkdirSync(path.join(work, 'serve')); fs.writeFileSync(path.join(work, 'serve', 'server.py'), '')
  fs.writeFileSync(path.join(work, '.gitignore'), 'local.cfg\n')
  sh(work, 'add', '-A'); sh(work, 'commit', '-qm', 'c1'); sh(work, 'tag', 'v0.1.1'); sh(work, 'push', '-q', 'origin', 'main', '--tags')
  sh(tmp, 'clone', '-q', origin, user)
  fs.writeFileSync(path.join(user, 'local.cfg'), 'mine')
  check('looksLikeStrataClone sees the marker files', SE.looksLikeStrataClone(user) && !SE.looksLikeStrataClone(tmp))
  tasks.push((async () => {
    check('version label is the tag', (await SE.gitVersionLabel(user)) === 'v0.1.1')
    fs.writeFileSync(path.join(work, 'setup.py'), 'v2'); sh(work, 'commit', '-qam', 'c2'); sh(work, 'tag', 'v0.1.2'); sh(work, 'push', '-q', 'origin', 'main', '--tags')
    check('latestRemoteTag finds the newest tag', (await SE.latestRemoteTag(origin)) === 'v0.1.2')
    let r = await SE.updateGitEngine(user)
    check('fast-forward update', r.updated === true && fs.readFileSync(path.join(user, 'setup.py'), 'utf8') === 'v2', JSON.stringify(r))
    check('update keeps untracked and ignored files', fs.readFileSync(path.join(user, 'local.cfg'), 'utf8') === 'mine')
    // rewrite upstream history
    sh(work, 'checkout', '-q', '--orphan', 'new'); sh(work, 'add', '-A'); sh(work, 'commit', '-qm', 'rewritten'); sh(work, 'branch', '-M', 'main')
    fs.writeFileSync(path.join(work, 'setup.py'), 'v3'); sh(work, 'commit', '-qam', 'c3'); sh(work, 'push', '-q', '-f', 'origin', 'main')
    r = await SE.updateGitEngine(user)
    check('rewritten history falls back to reset', r.updated === true && !r.error && fs.readFileSync(path.join(user, 'setup.py'), 'utf8') === 'v3', JSON.stringify(r))
    check('reset keeps ignored files', fs.readFileSync(path.join(user, 'local.cfg'), 'utf8') === 'mine')
    sh(user, 'checkout', '-q', '-b', 'my-pr')
    r = await SE.updateGitEngine(user)
    check('a branch without upstream is left alone', r.updated === false && /no upstream/.test(r.skipped || ''), JSON.stringify(r))
    sh(user, 'checkout', '-q', '--detach')
    r = await SE.updateGitEngine(user)
    check('detached HEAD is left alone', r.updated === false && r.skipped === 'detached HEAD', JSON.stringify(r))
  })().catch(e => { console.log('FAIL  git section threw: ' + e.message); failed++ }))
}

// -- GGUF reader, against Strata's own quantscope when available ---------------
const gen = path.join(tmp, 'gen.py')
fs.writeFileSync(gen, `
import struct, sys
def s(x): b=x.encode(); return struct.pack('<Q',len(b))+b
def kv(k,t,p): return s(k)+struct.pack('<I',t)+p
def make(path, arch, tensors, align=64):
    kvs=[kv('general.architecture',8,s(arch)), kv('general.alignment',4,struct.pack('<I',align)),
         kv('tokenizer.ggml.tokens',9,struct.pack('<IQ',8,300)+b''.join(s('tok%d'%i) for i in range(300))),
         kv('tokenizer.ggml.scores',9,struct.pack('<IQ',6,300)+b'\\0'*1200)]
    head=b'GGUF'+struct.pack('<I',3)+struct.pack('<Q',len(tensors))+struct.pack('<Q',len(kvs))+b''.join(kvs)
    infos=b''; off=0; blobs=[]
    for name,dims,tt,nb in tensors:
        infos+=s(name)+struct.pack('<I',len(dims))+b''.join(struct.pack('<Q',d) for d in dims)+struct.pack('<I',tt)+struct.pack('<Q',off)
        pad=(nb+align-1)//align*align; blobs.append(b'\\0'*pad); off+=pad
    hdr=head+infos; pad=(align-len(hdr)%align)%align
    open(path,'wb').write(hdr+b'\\0'*pad+b''.join(blobs))
d=sys.argv[1]
make(d+'/m-00001-of-00002.gguf','qwen4exp',[('blk.0.ffn_down_exps.weight',[256,64,8],21,110*256*64*8//256),('blk.0.attn_norm_exps.weight',[256],0,1024),('blk.0.attn_q.weight',[256,256],8,34*256*256//32)])
make(d+'/m-00002-of-00002.gguf','qwen4exp',[('blk.1.ffn_up_exps.weight',[256,64,8],42,66*256*64*8//256),('blk.1.hc_mix.weight',[64],1,128),('output.weight',[256,256],8,34*256*256//32)])
make(d+'/lone-00001-of-00002.gguf','qwen4exp',[('blk.0.ffn_down_exps.weight',[256,64,8],21,1000)])
make(d+'/other.gguf','llama',[('blk.0.ffn_down.weight',[256,256],12,144*256*256//256)])
`)
// -- per-engine verdicts: no architecture is assumed ------------------------------
{
  const entry = (arch, expert, bytes = 1000, tensors = 10) => ({ arch, tensors, bytes, expert_bytes: expert })
  const table = {
    'qwen/A': entry('qwen4exp', { IQ3_S: 500 }),
    'qwen/B': entry('qwen4exp', { Q2_0: 300 }),
    'glm/S': entry('glm5-next', { IQ2_S: 700 }, 2000, 20),
    _roles: {}
  }
  const fp = (arch, expertBytes, bytes = 1000, tensors = 10) => ({ arch, tensors, bytes, expertBytes })
  const v = (f, t = table) => S.strataVerdict(f, t)
  check('an exact file of any listed architecture is known', v(fp('glm5-next', { IQ2_S: 700 }, 2000, 20)).kind === 'known' && v(fp('glm5-next', { IQ2_S: 700 }, 2000, 20)).family === 'glm')
  check('the same experts with another size is a layout match', v(fp('qwen4exp', { IQ3_S: 500 }, 1234, 11)).kind === 'layout')
  check('an architecture the table does not list is unverified, never refused', v(fp('qwen35moe', { Q4_K: 9 })).kind === 'unverified' && v(fp(null, {})).kind === 'unverified')
  check('the unverified note names what the table lists', v(fp('x', {})).detail.includes('glm5-next, qwen4exp'))
  check('entries of other architectures are not compared with', v(fp('glm5-next', { Q2_0: 300 }, 2000, 20)).kind !== 'layout')
  check('an expert quantization no listed file uses is a no, within the architecture', v(fp('qwen4exp', { Q8_0: 1 })).kind === 'no')
  check('only the listed quantizations of that architecture is untested', v(fp('qwen4exp', { IQ3_S: 7 })).kind === 'untested')
  check('a table with no entries leaves everything unverified', S.strataVerdict(fp('qwen4exp', {}), { _roles: {} }).kind === 'unverified')
  check('the table hash follows the architecture of an entry', S.strataTableHash(table) !== S.strataTableHash({ ...table, 'glm/S': entry('other', { IQ2_S: 700 }, 2000, 20) }))
  check('the engine without a table is unverified', S.STRATA_NO_TABLE.kind === 'unverified')
  const by = { Strata: { kind: 'unverified' }, Fork: { kind: 'known', family: 'glm' }, Third: { kind: 'no' } }
  check('the best verdict across engines wins', S.bestStrataInfo(by).key === 'Fork' && S.bestStrataInfo({}) === null)
  check('a pinned engine answers for itself', S.strataInfoFor({ strata: by.Fork, strataEngines: by }, 'Strata').kind === 'unverified' && S.strataInfoFor({ strata: by.Fork, strataEngines: by }, 'Missing').kind === 'known' && S.strataInfoFor({ strata: by.Fork, strataEngines: by }, null).kind === 'known')
  check('a model nobody can run is not accepted by the engine', E.engineAcceptsModel('strata', { strata: { kind: 'unverified' } }) === false && E.engineAcceptsModel('strata', { strata: { kind: 'known' } }) === true)
}

// -- family and variant dropdowns ---------------------------------------------------
{
  const setup = [
    'MODELS = {',
    '    # a comment with "quotes": { and braces',
    '    "Q1": {"about": "plain", "ram_gb": 4},',
    '    "Z": {"about": "only for other", "families": ("other",)},',
    '}',
    'FAMILIES = {',
    '    "qwen": {"title": "Qwen", "hf": hf("a/b") + "{q}/"},',
    '    "other": {"title": "Other"},',
    '}',
    'OWN_PATH_FAMILIES = {',
    '    "own": {"title": "Own", "models": {"A": {"about": "a"}, "B": {"ram_gb": 1}}, "tag": "own-"},',
    '}',
    'x = MODELS[m].get("families", ("qwen", "swift"))'
  ].join('\n')
  const tbl = { 'qwen/T1': { arch: 'a' }, 'qwen/T2': { arch: 'a' }, _roles: {} }
  const c = C.parseStrataCatalog(setup, tbl).families
  check('catalog: the table gives the variants of the families it lists', eq2(c.qwen, ['T1', 'T2']))
  check('catalog: setup.py adds the other families, variants by its own default and "families" rules', eq2(c.other, ['Z']) && !('Q1' in c.other))
  check('catalog: an own-path family brings its models', eq2(c.own, ['A', 'B']))
  check('catalog: setup.py alone is enough, and a table alone', eq2(C.parseStrataCatalog(setup, null).families.qwen, ['Q1']) && eq2(C.parseStrataCatalog(null, tbl).families, { qwen: ['T1', 'T2'] }))
  {
    const fixture = 'QWEN9_FAMILIES = {\n    q9.FAMILY: {\n        "title": "x", "models": {**{b: {"about": 1} for b in q9.BUILDS}, **{b: {"about": 2} for b in q9.GGUF_BUILDS[::-1]}},\n        "legacy_models": {b: {} for b in q9.OLD},\n    }\n}\n'
    const mods = { q9: 'FAMILY = "qwen9"\nBUILDS = ("A", "B")\nGGUF_BUILDS = ("C", D)\nD = "Dee"\nOLD = ("Z",)\n' }
    check('catalog: any <NAME>_FAMILIES dict is read, with every comprehension of its models and bare constants', eq2(C.parseStrataCatalog(fixture, null, n => mods[n] ?? null).families, { qwen9: ['A', 'B', 'Dee', 'C'] }))
  }
  check('catalog: nothing to read gives an empty catalog', eq2(C.parseStrataCatalog(null, null).families, {}) && eq2(C.parseStrataCatalog('garbage {', {}).families, {}))
  if (strataDir) {
    const real = C.parseStrataCatalog(fs.readFileSync(path.join(strataDir, 'setup.py'), 'utf8'), JSON.parse(fs.readFileSync(path.join(strataDir, 'data', 'gguf_fingerprints.json'), 'utf8')), readModule).families
    check('catalog: the real Strata offers every family its --family takes', ['qwen', 'swift', 'coder', 'unsloth', 'gyro', 'qwen36', 'hy4-flash', 'inkling-2-mini'].every(f => f in real), Object.keys(real).join())
    check('catalog: own-path variants are listed', real.qwen36 && real.qwen36.includes('Q8_0'))
    check('catalog: without the strata_control modules the Hy4 and Inkling families are left out, the rest stays', !('hy4-flash' in C.parseStrataCatalog(fs.readFileSync(path.join(strataDir, 'setup.py'), 'utf8'), null).families) && 'qwen36' in C.parseStrataCatalog(fs.readFileSync(path.join(strataDir, 'setup.py'), 'utf8'), null).families)
  } else {
    console.log('SKIP  catalog against the real setup.py (no Strata clone)')
  }
}
function eq2(a, b) { return JSON.stringify(a) === JSON.stringify(b) }

let pythonOk = true
try { execFileSync('python3', [gen, tmp]) } catch { pythonOk = false }
if (!pythonOk) {
  skip('GGUF reader checks (python3 missing)')
} else {
  tasks.push((async () => {
    const multi = await G.fingerprintGguf(path.join(tmp, 'm-00001-of-00002.gguf'))
    check('reader sums both shards and skips the norm-named tensor',
      multi.arch === 'qwen4exp' && multi.tensors === 6 && multi.expertBytes.IQ3_S === 56320 && multi.expertBytes.Q2_0 === 33792, JSON.stringify(multi))
    check('incomplete shard set yields null', (await G.fingerprintGguf(path.join(tmp, 'lone-00001-of-00002.gguf'))) === null)
    {
      // A split model weighs all its shards, and its keys are in the first.
      const w = S.strataWeightsFromFingerprint(multi)
      check('weights of a split GGUF are the experts and the rest of every shard', w.source === 'gguf' && w.expertBytes === 90112 && w.denseBytes === multi.bytes - 90112 && w.denseBytes >= 140416 && w.expertByType.IQ3_S === 56320, JSON.stringify(w))
      const first = path.join(tmp, 'm-00001-of-00002.gguf'), second = path.join(tmp, 'm-00002-of-00002.gguf')
      check('the first shard is where the keys are, from any shard of the set', G.ggufFirstShard(second) === first && G.ggufFirstShard(first) === first && G.ggufFirstShard(path.join(tmp, 'other.gguf')) === path.join(tmp, 'other.gguf'))
      check('a later shard whose first shard is missing stands for itself', G.ggufFirstShard(path.join(tmp, 'gone-00002-of-00002.gguf')) === path.join(tmp, 'gone-00002-of-00002.gguf'))
      const full = await G.ggufSetSize(second), part = await G.ggufSetSize(path.join(tmp, 'lone-00001-of-00002.gguf')), one = await G.ggufSetSize(path.join(tmp, 'other.gguf'))
      check('set size counts every shard that exists', full.present === 2 && full.total === 2 && full.bytes === fs.statSync(first).size + fs.statSync(second).size, JSON.stringify(full))
      check('set size of a set with a shard missing says so', part.present === 1 && part.total === 2 && part.bytes === fs.statSync(path.join(tmp, 'lone-00001-of-00002.gguf')).size, JSON.stringify(part))
      check('set size of a single file', one.present === 1 && one.total === 1 && one.bytes === fs.statSync(path.join(tmp, 'other.gguf')).size, JSON.stringify(one))
      // The same tensors in one file weigh the same as in two shards.
      check('an incomplete set gives no weights, so no estimate from half a model', (await G.fingerprintGguf(path.join(tmp, 'lone-00001-of-00002.gguf'))) === null)
    }
    const other = await G.fingerprintGguf(path.join(tmp, 'other.gguf'))
    check('another architecture is read, not refused', other.arch === 'llama' && S.strataVerdict(other, {}).kind === 'unverified')
    if (hasStrata) {
      const py = JSON.parse(execFileSync('python3', ['-c', `
import sys, json, os
sys.path.insert(0, ${JSON.stringify(path.join(strataDir, 'tools'))})
import strata_inspect as si, quantscope as qs
def src(p): return qs.Source(os.path.basename(p), os.path.getsize(p), path=p)
d=${JSON.stringify(tmp)}
arch,ts=si.read_headers([src(d+'/m-00001-of-00002.gguf'), src(d+'/m-00002-of-00002.gguf')])
fp=si.fingerprint(arch,ts)
print(json.dumps({k:fp[k] for k in ('arch','tensors','bytes','expert_bytes')}))
`]).toString())
      check('reader agrees with strata_inspect.py', py.arch === multi.arch && py.tensors === multi.tensors && py.bytes === multi.bytes &&
        JSON.stringify(py.expert_bytes) === JSON.stringify(multi.expertBytes), JSON.stringify(py))
    } else skip('reader parity with strata_inspect.py')
  })().catch(e => { console.log('FAIL  reader threw: ' + e.message); failed++ }))
}

// -- mirrored constants and flags vs a Strata clone ---------------------------
if (hasStrata) {
  const setup = fs.readFileSync(path.join(strataDir, 'setup.py'), 'utf8')
  const table = JSON.parse(fs.readFileSync(path.join(strataDir, 'data', 'gguf_fingerprints.json'), 'utf8'))
  const bundled = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'strata-fingerprints.json'), 'utf8'))
  check('bundled fingerprint table matches the clone (refresh resources/strata-fingerprints.json if not)',
    S.strataTableHash(table) === S.strataTableHash(bundled), `${S.strataTableHash(table)} vs ${S.strataTableHash(bundled)}`)
  const num = (re) => { const m = setup.match(re); return m ? parseFloat(m[1]) : NaN }
  check('LOW_RAM_HEADROOM_GB', num(/^LOW_RAM_HEADROOM_GB = ([0-9.]+)/m) === S.STRATA_LOW_RAM_HEADROOM_GB)
  check('KV cell bytes (q4_0, k8v4)', num(/KV_CELL_BYTES = \{"q4_0": (\d+)/) === S.STRATA_KV_CELL_BYTES.q4_0 && num(/"k8v4": (\d+)\}/) === S.STRATA_KV_CELL_BYTES.k8v4)
  check('13 KV cells per token and ~5 GB base VRAM', /kv_tok = 13 \* KV_CELL_BYTES/.test(setup) && /vram_gb - 5 - \(MTP_VRAM_GB if mtp else 0\.0\) - longer/.test(setup))
  check('MTP_VRAM_GB', num(/^MTP_VRAM_GB = ([0-9.]+)/m) === S.STRATA_MTP_VRAM_GB)
  check('RAM left beside the resident budget and beside every expert', num(/^UNSLOTH_BUDGET_LEFT_GB = (\d+)/m) === 17 && num(/^UNSLOTH_RESIDENT_BESIDE_GB = (\d+)/m) === 16)
  check('nominal RAM sizes and margin', /^NOMINAL_RAM_GB = \(16, 24, 32, 48, 64, 96, 128, 192, 256\)/m.test(setup) && num(/^NOMINAL_RAM_MARGIN = ([0-9.]+)/m) === 0.03)
  check('IQ3 RAM headroom of 24 GB', /ctx \* 13 \* 1056 \/ 1e9 \+ 24/.test(setup))
  const models = JSON.parse(execFileSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(strataDir)})
import setup
print(json.dumps({k: {"arenaGb": v["arena_gb"], "ramGb": v["ram_gb"], "budget": bool(v.get("budget")), "nvidiaOnly": bool(v.get("nvidia_only"))} for k, v in setup.MODELS.items()}))
`]).toString())
  const tableDiffs = []
  for (const [name, v] of Object.entries(models)) {
    const mine = S.STRATA_VARIANTS[name]
    if (!mine) tableDiffs.push(name + ' missing')
    else if (mine.arenaGb !== v.arenaGb || mine.ramGb !== v.ramGb || mine.budget !== v.budget || mine.nvidiaOnly !== v.nvidiaOnly) tableDiffs.push(name + ' differs')
  }
  for (const name of Object.keys(S.STRATA_VARIANTS)) if (!models[name]) tableDiffs.push(name + ' not in setup.py')
  check('variant table matches setup.py MODELS (arena GB, RAM GB, budget, NVIDIA only)', tableDiffs.length === 0, tableDiffs.join(', '))
  // The resident budget against setup's resident_budget_gib / unsloth_budget (no unified-memory GPU).
  const budgets = JSON.parse(execFileSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(strataDir)})
import setup
out = []
for model, d in setup.MODELS.items():
    if not d.get("budget"):
        continue
    # Whole sizes, then readings a PC reports just under (or between) the sizes it is sold with.
    for ram in list(range(16, 201, 4)) + [31.2, 47.0, 62.5, 62.1, 63.1, 63.9, 95.4, 127.5, 59.5, 40.5, 41.5]:
        for kv in (0.0, 1.7, 6.9):
            out.append([model, ram, kv, setup.resident_budget_gib(model, ram, kv) if setup.unsloth_budget(model, ram) else None])
print(json.dumps(out))
`]).toString())
  const budgetWrong = budgets.filter(([model, ram, kv, want]) => S.strataResidentBudgetGib(model, ram, kv) !== want)
  check(`resident budget agrees with setup.py (${budgets.length} cases)`, budgetWrong.length === 0, JSON.stringify(budgetWrong.slice(0, 3)))
  check('only Unsloth-style files get a resident budget', S.strataResidentBudgetGib('IQ3_S', 64) === null && S.strataResidentBudgetGib('UD-IQ4_XS', 0) === null && S.strataResidentBudgetGib('UD-IQ4_XS', 32) === 15 && S.strataResidentBudgetGib('UD-IQ4_XS', 24) === 8)
  // The recommended context against Strata's own ram_ctx / low_ram_wanted.
  const expected = JSON.parse(execFileSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(strataDir)})
import setup
out = []
for model in setup.MODELS:
    for vram in (8, 12, 16, 22, 24, 32):
        for ram in range(16, 201, 4):
            small = vram
            rec = 32768 if small < 14 else 65536 if small < 20 else 131072
            if setup.MODELS[model].get("budget"):
                rec = 8192 if small < 14 else 32768
            lr = setup.low_ram_wanted(model, ram, "auto")
            rec = min(rec, setup.ram_ctx(model, ram, lr))
            out.append([model, vram, ram, rec])
print(json.dumps(out))
`]).toString())
  const wrong = expected.filter(([model, vram, ram, rec]) => S.strataRecommendedContext({ variant: model, vramTotalGb: vram, ramTotalGb: ram }) !== rec)
  check(`recommended context agrees with setup.py (${expected.length} cases)`, wrong.length === 0, JSON.stringify(wrong.slice(0, 3)))
  // The low-RAM decision on a fine RAM grid (the grid above steps 4 GB and cannot see a unit slip).
  {
    const rams = []
    for (let r = 16; r <= 200; r += 0.5) rams.push(r)
    const choices = ['auto', 'on', 'off', 'mmap', 'resident']
    const want = JSON.parse(execFileSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(strataDir)})
import setup
rams = ${JSON.stringify(rams)}
print(json.dumps({m: {c: [setup.low_ram_wanted(m, r, c) for r in rams] for c in ${JSON.stringify(choices)}} for m in setup.MODELS}))
`], { maxBuffer: 1 << 26 }).toString())
    const lowWrong = []
    for (const m of Object.keys(S.STRATA_VARIANTS)) for (const c of choices) rams.forEach((r, i) => {
      if (S.estimateStrataMemory({ variant: m, context: 32768, vramGb: 24, ramGb: r, lowRam: c }).lowRam !== want[m][c][i]) lowWrong.push(`${m}/${c}/${r}`)
    })
    check(`low-RAM decision agrees with setup.py (${Object.keys(S.STRATA_VARIANTS).length * choices.length * rams.length} cases)`, lowWrong.length === 0, lowWrong.slice(0, 4).join(' '))
    // Strata's own family lists: the memory model is picked by family.
    const fams = JSON.parse(execFileSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(strataDir)})
import setup
print(json.dumps([list(setup.FAMILIES), list(setup.OWN_PATH_FAMILIES)]))
`]).toString())
    check('Flash-Next and own-path family lists match setup.py', JSON.stringify(fams[0]) === JSON.stringify(S.STRATA_FLASH_FAMILIES) && JSON.stringify(fams[1]) === JSON.stringify(S.STRATA_OWN_PATH_FAMILIES), JSON.stringify(fams))
  }
  // The Hy4-Flash and Inkling placements against hy4_fit.compute / inkling_fit.compute.
  {
    const run = code => JSON.parse(execFileSync('python3', ['-c', `import sys, json\nsys.path.insert(0, ${JSON.stringify(strataDir)})\n` + code], { maxBuffer: 1 << 28 }).toString())
    const hyGrid = { vram: [0, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64], ram: [8, 16, 32, 64, 128, 256], ctx: [4096, 8192, 20480, 20481, 32768, 65536, 131072, 262144], vision: [false, true] }
    const hy = run(`
from strata_control import hy4_fit as H
g = json.loads(${JSON.stringify(JSON.stringify(hyGrid))})
rows = []
for b, info in H.BUILDS.items():
    for v in g['vram']:
        for r in g['ram']:
            for c in g['ctx']:
                for vis in g['vision']:
                    p = H.compute(b, v, r, c, vis)
                    rows.append([info['dense_gb'], info['bodies_gb'], v, r, c, vis, p['vram_gb'], p['ram_gb'], p['ssd_gb']])
print(json.dumps(rows))`)
    const hyWrong = hy.filter(([dense, bodies, v, r, c, vis, pv, pr, ps]) => {
      const t = SM.hy4Place(dense, bodies, v, r, c, vis)
      return Math.abs(t.vramGb - pv) > 1e-9 || Math.abs(t.ramGb - pr) > 1e-9 || Math.abs(t.ssdGb - ps) > 1e-9
    })
    check(`Hy4-Flash placement agrees with hy4_fit.compute (${hy.length} cases)`, hyWrong.length === 0, JSON.stringify(hyWrong.slice(0, 2)))
    check('Hy4-Flash grid reaches VRAM, RAM and SSD', hy.some(r => r[8] > 0) && hy.some(r => r[7] > 0) && hy.some(r => r[8] === 0 && r[7] > 0 && r[6] > 0))
    const q4Grid = { vram: [0, 6, 8, 12, 16, 24, 32, 48], ram: [16, 32, 64, 128], ctx: [8192, 131072, 524288, 1048576], mtp: [true, false], kv: ['int8', 'fp16', 'k8v4', 'q4_0', 'fp8', null], unified: [false, true] }
    const q4 = run(`
from strata_control import qwen4_fit as Q
g = json.loads(${JSON.stringify(JSON.stringify(q4Grid))})
rows = []
tb, pb = Q.gguf_trunk_bytes(), Q.gguf_ple_bytes()
for v in g['vram']:
    for r in g['ram']:
        for c in g['ctx']:
            for m in g['mtp']:
                for k in g['kv']:
                    for u in g['unified']:
                        need, ram, mode = Q.gguf_plan(v, r, unified=u, ctx=c, mtp=m, kv=k)
                        rows.append([tb, pb, v, r, c, m, k, u, need, ram, mode])
print(json.dumps(rows))`)
    const q4Wrong = q4.filter(([tb, pb, v, r, c, m, k, u, need, ram, mode]) => {
      const t = SM.qwen4GgufPlan({ trunkBytes: tb, pleBytes: pb, vramGib: v, ramGib: r, ctx: c, mtp: m, kv: k, unified: u })
      return Math.abs(t.needGib - need) > 1e-9 || Math.abs(t.ramNeedGib - ram) > 1e-9 || t.mode !== mode
    })
    check(`Qwen4 GGUF plan agrees with qwen4_fit.gguf_plan (${q4.length} cases)`, q4Wrong.length === 0, JSON.stringify(q4Wrong.slice(0, 2)))
    check('Qwen4 grid reaches resident, hybrid and drive', ['resident', 'hybrid', 'drive'].every(m => q4.some(r => r[10] === m)))
    const inGrid = { vram: [0, 4, 6, 8, 12, 16, 24, 32], ram: [8, 16, 32, 64, 128], ctx: [4096, 32768, 131072, 262144], parallel: [1, 4, 8, 16, 64], backend: [null, 'cuda', 'hip', 'sycl'], vision: [false, true], dspark: [true, false], fp8: [null, true, false] }
    const ink = run(`
from strata_control import inkling_fit as I
g = json.loads(${JSON.stringify(JSON.stringify(inGrid))})
rows = []
for b in ['SQ-20', 'SQ-10', 'GSQ-RCO-IQ3_S', 'UD-Q4_K_XL']:
    for be in g['backend']:
        bodies = I.bodies_gb_for(b, be); dense = I.dense_gb_for(b, be)
        for v in g['vram']:
            for r in g['ram']:
                for c in g['ctx']:
                    for par in g['parallel']:
                        for vis in g['vision']:
                            for ds in g['dspark']:
                                for fp in g['fp8']:
                                    if fp is not None and be != 'hip': continue
                                    p = I.compute(b, v, r, c, vis, par, ds, backend=be, fp8_kv=fp)
                                    rows.append([bodies, dense, v, r, c, par, vis, ds, be, fp, p['vram_gb'], p['ram_gb'], p['ssd_gb'], p['host_kv_gb'], p['kv_dtype'], p['full_vram'], p.get('kv_fits', True)])
print(json.dumps(rows))`)
    const inkWrong = ink.filter(([bodies, dense, v, r, c, par, vis, ds, be, fp, pv, pr, ps, ph, kd, fv, kf]) => {
      const t = SM.inklingPlace({ denseGb: dense, bodiesGb: bodies, vramGib: v, ramGib: r, ctx: c, vision: vis, parallel: par, dspark: ds, backend: be, fp8Kv: fp })
      return Math.abs(t.vramGb - pv) > 1e-9 || Math.abs(t.ramGb - pr) > 1e-9 || Math.abs(t.ssdGb - ps) > 1e-9 || Math.abs(t.hostKvGb - ph) > 1e-9 || t.kvDtype !== kd || t.fullVram !== fv || t.kvFits !== kf
    })
    check(`Inkling placement agrees with inkling_fit.compute (${ink.length} cases)`, inkWrong.length === 0, JSON.stringify(inkWrong.slice(0, 2)))
    check('Inkling grid reaches resident, RAM, SSD, host KV and FP8', ink.some(r => r[15]) && ink.some(r => r[11] > 0) && ink.some(r => r[12] > 0) && ink.some(r => r[13] > 0) && ink.some(r => r[14] === 'fp8') && ink.some(r => r[16] === false))
    // A GGUF's experts, sized from its own tensor types, against bodies_gb_for (which rounds to 0.01 GB).
    const builds = run(`
from strata_control import inkling_fit as I
out = {}
for b, info in I.BUILDS.items():
    if info.get('format') != 'gguf': continue
    out[b] = {'elems': info['expert_elems_e9'], 'by': {be: I.bodies_gb_for(b, be) for be in ['cuda','hip','sycl','metal']}}
print(json.dumps(out))`)
    const blocks = { F32: [1, 4], F16: [1, 2], BF16: [1, 2], Q4_0: [32, 18], Q5_0: [32, 22], Q8_0: [32, 34], Q3_K: [256, 110], Q4_K: [256, 144], Q5_K: [256, 176], IQ1_S: [256, 50], IQ2_XXS: [256, 66], IQ2_XS: [256, 74], IQ2_S: [256, 82], IQ3_XXS: [256, 98], IQ3_S: [256, 110], IQ4_NL: [32, 18], IQ4_XS: [256, 136], MXFP4: [32, 17], NVFP4: [64, 36], Q2_0: [64, 18] }
    let worst = 0, unknown = null
    for (const [b, v] of Object.entries(builds)) {
      const byType = {}
      for (const [t, e9] of Object.entries(v.elems)) { if (!blocks[t]) unknown = t; else byType[t] = e9 * 1e9 * blocks[t][1] / blocks[t][0] }
      const w = { source: 'gguf', denseBytes: 0, expertBytes: Object.values(byType).reduce((a, c) => a + c, 0), expertByType: byType }
      for (const be of ['cuda', 'hip', 'sycl', 'metal']) worst = Math.max(worst, Math.abs(SM.inklingBodiesGb(w, be) - v.by[be]))
    }
    check('Inkling GGUF experts are sized like bodies_gb_for on every backend', unknown === null && worst < 0.015, `worst ${worst.toFixed(4)} GB${unknown ? ' unknown type ' + unknown : ''}`)
  }
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'engine-cards', 'strata.json'), 'utf8')).params
  // Every add_argument of setup.py and serve/server.py, hidden flags included.
  const readArgs = file => JSON.parse(execFileSync('python3', ['-c', `
import ast, json
tree = ast.parse(open(${JSON.stringify(file)}, encoding="utf-8").read())
out = []
def lit(n):
    try: return ast.literal_eval(n)
    except Exception: return None
for n in ast.walk(tree):
    if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "add_argument":
        kw = {k.arg: k.value for k in n.keywords}
        t = kw.get("type")
        out.append({"flag": lit(n.args[0]), "action": lit(kw["action"]) if "action" in kw else None,
                    "type": ast.unparse(t) if t is not None else None, "choices": lit(kw["choices"]) if "choices" in kw else None})
print(json.dumps(out))
`]).toString())
  const setupArgs = readArgs(path.join(strataDir, 'setup.py'))
  const serverArgs = readArgs(path.join(strataDir, 'serve', 'server.py'))
  const bySetup = Object.fromEntries(setupArgs.map(a => [a.flag, a]))
  const byServer = Object.fromEntries(serverArgs.map(a => [a.flag, a]))
  const byLaunch = { ...bySetup, ...byServer }
  const params = schema.categories.flatMap(c => c.commands)
  const grouped = new Set([...params.map(p => p.arg), ...S.STRATA_OWN_FLAGS, ...S.STRATA_ACTION_FLAGS])
  // Defined but never read anywhere in setup.py, and hidden from --help.
  grouped.add('--skip-build')
  const ungrouped = Object.keys(bySetup).filter(f => !grouped.has(f))
  check('every setup.py flag is a Template parameter, one XLM sets itself, or a leave-out action', ungrouped.length === 0, ungrouped.join(' '))
  const gone = [...params.filter(p => !p.internal).map(p => p.arg), ...S.STRATA_OWN_FLAGS, ...S.STRATA_ACTION_FLAGS].filter(f => !byLaunch[f])
  check('every flag XLM names exists in setup.py or serve/server.py', gone.length === 0, gone.join(' '))
  const both = params.map(p => p.arg).filter(f => S.STRATA_OWN_FLAGS.has(f) && !['--family', '--model', '--host', '--api-key'].includes(f) || S.STRATA_ACTION_FLAGS.has(f))
  check('no Template parameter is also a flag the launch sets or leaves out', both.length === 0, both.join(' '))
  const kinds = []
  for (const p of params) {
    const a = bySetup[p.arg] ?? byServer[p.arg]
    if (!a) continue
    const isSwitch = a.action === 'store_true' || a.action === 'store_false'
    if ((p.type === 'boolean') !== isSwitch) kinds.push(p.arg + ' (switch)')
    if (p.type === 'number' && !/int|float/.test(a.type || '')) kinds.push(p.arg + ' (number)')
    // setup's own alias for "no" (--vision none) is read by strataVisionReader but not offered twice.
    const known = p.arg === '--vision' ? ['none'] : []
    if (Array.isArray(a.choices) && p.type === 'select' && p.arg !== '--drafter') {
      const have = new Set(p.options)
      if (a.choices.some(c => !have.has(c) && !known.includes(c)) || p.options.some(o => !a.choices.includes(o))) kinds.push(p.arg + ' (choices)')
    }
  }
  check('Template parameters have the type and choices setup.py or serve/server.py gives them', kinds.length === 0, kinds.join(' '))
  check('KV cell bytes for every precision (setup.py UD_FIT_KV_BYTES)', (() => {
    const m = setup.match(/^UD_FIT_KV_BYTES = \{([^}]*)\}/m)
    if (!m) return false
    const want = Object.fromEntries([...m[1].matchAll(/"(\w+)": (\d+)/g)].map(x => [x[1], Number(x[2])]))
    return Object.keys(want).length === Object.keys(S.STRATA_KV_CELL_BYTES).length && Object.entries(want).every(([k, v]) => S.STRATA_KV_CELL_BYTES[k] === v)
  })())
  const drafterChoices = (setup.match(/add_argument\("--drafter", choices=\[([^\]]*)\]/) || [])[1] || ''
  const schemaDrafter = schema.categories.flatMap(c => c.commands).find(p => p.arg === '--drafter')
  const setupDrafter = [...drafterChoices.matchAll(/"(\w+)"/g)].map(m => m[1])
  const draftingSrc = fs.readFileSync(path.join(strataDir, 'strata_control', 'drafting.py'), 'utf8')
  const modes = [...(draftingSrc.match(/^MODES = \(([^)]*)\)/m) || [])[1].matchAll(/"(\w+)"/g)].map(m => m[1])
  // The families with their own installer: what setup.py and their modules say, as Python reads it.
  const real = JSON.parse(execFileSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(strataDir)})
import setup
from strata_control import hy4_family, inkling_family
tags = {}
own = (setup.HY4_FAMILIES, setup.INKLING_FAMILIES, setup.LING32_FAMILIES, setup.QWEN4_FAMILIES)
for d in (setup.FAMILIES, setup.OWN_PATH_FAMILIES, getattr(setup, "MULTI_FILE_FAMILIES", {}), *own):
    tags.update({k: v["tag"] for k, v in d.items()})
models = {k: list(v["models"]) for d in own for k, v in d.items()}
shape = {}
for d, mod in ((setup.HY4_FAMILIES, hy4_family), (setup.INKLING_FAMILIES, inkling_family)):
    for k, v in d.items():
        shape[k] = {"title": v["title"], "drafter": mod.DEFAULT_DRAFTER, "drafters": list(mod.DRAFTERS), "context": mod.DEFAULT_CONTEXT, "models": list(v["models"])}
print(json.dumps({"tags": tags, "shape": shape, "models": models}))
`]).toString())
  const realTags = real.tags
  const shapeFams = Object.keys(real.shape)
  // XLM saves the choice itself (strata_control/drafting.py MODES) and sends setup the --drafter values it takes.
  // dfly2 (Hy4-Flash) and dflash2 (Inkling-2-Mini) are those families' drafters (their DRAFTERS). Only dfly2 is new
  // to the list; dspark, which setup.py still takes, was Inkling-2-Mini's before DFlash 2 and is not offered.
  const shapeDrafters = [...new Set(shapeFams.map(f => real.shape[f].drafter))]
  const ownDrafters = shapeDrafters.filter(d => !modes.includes(d))
  const retiredDrafters = ['dspark']
  check('drafter choices are drafting.py MODES plus the Hy4 and Inkling drafters, and setup.py --drafter takes only ones XLM offers', !!schemaDrafter && setupDrafter.length > 0 && modes.length > 0 &&
    schemaDrafter.options.join() === [...modes.filter(m => m !== 'off'), ...ownDrafters, 'off'].join() && setupDrafter.every(c => schemaDrafter.options.includes(c) || retiredDrafters.includes(c)) &&
    DM.DRAFTING_MODES.join() === modes.join() && DM.SHAPE_DRAFTERS.join() === ownDrafters.join(), `${drafterChoices} | ${modes} | ${shapeDrafters}`)
  check('Hy4 and Inkling families mirror their modules: drafter, context, title, drafters', shapeFams.length > 0 && shapeFams.join() === Object.keys(S.STRATA_SHAPE_FAMILIES).join() && shapeFams.every(f => {
    const r = real.shape[f], m = S.STRATA_SHAPE_FAMILIES[f]
    return m && r.title.endsWith(m.title) && m.drafter === r.drafter && m.drafterLabel.toLowerCase() === r.drafter && m.context === r.context && r.drafters.join() === ['off', r.drafter].join()
  }), JSON.stringify(real.shape))
  check('catalog: Hy4 and Inkling variants are the ones setup.py lists, in its order', shapeFams.every(f => JSON.stringify(C.parseStrataCatalog(setup, null, readModule).families[f]) === JSON.stringify(real.shape[f].models)), JSON.stringify(C.parseStrataCatalog(setup, null, readModule).families))
  {
    // The names setup.py gives the Qwen4 GGUF builds, placed by the catalog read from the same setup.py.
    const fams = C.parseStrataCatalog(setup, null, readModule).families
    const names = JSON.parse(execFileSync('python3', ['-c', `import sys, json\nsys.path.insert(0, ${JSON.stringify(strataDir)})\nfrom strata_control import qwen4_family as Q\nprint(json.dumps([[b, Q.GGUF_QUANTS[b]["shard1"][0]] for b in Q.GGUF_BUILDS]))`]).toString())
    check('every Qwen4 GGUF build file name is placed in its family and variant, whatever the table says', names.length > 0 && names.every(([b, file]) => {
      const r = S.strataVerdictWithName({ kind: 'untested', detail: 'x' }, file, fams)
      return r.kind === 'known' && r.family === 'qwen4-35b-a3b' && r.model === b
    }), JSON.stringify(names))
  }
  check('catalog: every family with its own installer lists the variants setup.py lists, in its order', Object.keys(real.models).length > 0 && Object.keys(real.models).every(f => JSON.stringify(C.parseStrataCatalog(setup, null, readModule).families[f]) === JSON.stringify(real.models[f])), JSON.stringify(C.parseStrataCatalog(setup, null, readModule).families))
  const readTags = C.parseFamilyTags(setup, readModule)
  check('family tags read from setup.py are the ones it names run configs by', Object.keys(realTags).length > 0 && JSON.stringify(Object.entries(realTags).sort()) === JSON.stringify(Object.entries(readTags).sort()), JSON.stringify(readTags))
  // The KV modes (and the schema's --kv choices) follow the newest Strata; a release older than fp8 and k8v8 lacks the file.
  const kvFile = path.join(strataDir, 'strata_cli', 'launch', 'settings.py')
  if (fs.existsSync(kvFile) && /^INKLING_KV_MODES_CUDA = /m.test(fs.readFileSync(kvFile, 'utf8'))) {
    check('KV modes Inkling-2-Mini takes', (() => {
      const m = fs.readFileSync(kvFile, 'utf8').match(/^INKLING_KV_MODES_CUDA = \(([^)]*)\)/m)
      const modes = m ? [...m[1].matchAll(/"(\w+)"/g)].map(x => x[1]) : []
      return modes.length > 0 && [...modes].sort().join() === [...S.STRATA_INKLING_KV].sort().join()
    })())
  } else console.log('SKIP  KV modes Inkling-2-Mini takes (this Strata predates them)')
  const drafting = draftingSrc
  const supported = ((drafting.match(/^SUPPORTED_FAMILIES = \(([^)]*)\)/m) || [])[1] || '').split(',').map(x => x.trim().replace(/"/g, '')).filter(Boolean)
  check('DFlash2 families match strata_control/drafting.py', supported.length > 0 && supported.join() === S.STRATA_DFLASH2_FAMILIES.join(), supported.join())
  const drafts = (setup.match(/^DRAFT_VOCABS = \{([^}]*)\}/m) || [])[1] || ''
  const schemaDrafts = schema.categories.flatMap(c => c.commands).find(p => p.arg === '--draft-vocab').options
  check('draft-vocab choices', schemaDrafts.every(o => drafts.includes('"' + o + '"')) && (drafts.match(/"draft_vocab/g) || []).length === schemaDrafts.length)
} else {
  skip('mirrored constants, variant table and schema flags')
}

// -- one instance per OS -------------------------------------------------------
const GE = bundle('src/main/strataEngine.ts', 'strataengine')
tasks.push((async () => {
  const NATIVE = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform]
  const OTHER = NATIVE === 'windows' ? 'linux' : 'windows'
  const forkDir = path.join(tmp, 'engines', 'Strata')
  const win = path.join(forkDir, 'Strata')
  fs.mkdirSync(path.join(win, 'serve'), { recursive: true })
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' }).trim()
  g(win, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(win, 'setup.py'), 'print(1)\n'); fs.writeFileSync(path.join(win, 'serve', 'server.py'), '')
  fs.writeFileSync(path.join(win, '.gitignore'), '/.venv/\n/build/\n')
  g(win, 'add', '.'); g(win, 'commit', '-q', '-m', 'one'); g(win, 'tag', 'v1.0.0')
  fs.writeFileSync(path.join(win, 'setup.py'), 'print(2)\n'); g(win, 'commit', '-q', '-am', 'two')
  g(win, 'remote', 'add', 'origin', 'https://github.com/o/Strata.git')
  // what the other OS's launcher left in its clone
  fs.mkdirSync(path.join(win, '.venv', 'Scripts'), { recursive: true }); fs.writeFileSync(path.join(win, '.venv', 'Scripts', 'python.exe'), '')
  fs.mkdirSync(path.join(win, 'build'), { recursive: true }); fs.writeFileSync(path.join(win, 'build', 'CMakeCache.txt'), 'x')
  // make it look like a clone made on the other OS
  const cfgPath = path.join(win, '.git', 'config')
  const flavour = { windows: '\tfilemode = false\n\tsymlinks = false\n\tignorecase = true\n', linux: '\tfilemode = true\n', macos: '\tfilemode = true\n\tignorecase = true\n\tprecomposeunicode = true\n' }
  const setFlavour = (os) => fs.writeFileSync(cfgPath, fs.readFileSync(cfgPath, 'utf8').replace(/^\s*(filemode|symlinks|ignorecase|precomposeunicode)\s*=.*$/gmi, '').replace(/\[core\]\n/, '[core]\n' + flavour[os]))
  setFlavour(OTHER)

  const found = GE.gitEngineInstances(forkDir)
  check('a clone is listed with the OS that made it', found.length === 1 && found[0].path === win && found[0].os === OTHER)
  check('the other OS\'s clone is not this OS\'s instance', GE.instanceForOs(found, NATIVE) === undefined && GE.instanceForOs(found, OTHER)?.path === win)
  check('it is the one to make this OS\'s from', GE.instanceToCopy(found, NATIVE)?.path === win && GE.instanceToCopy(found, OTHER) === undefined)
  check('a folder that is not a clone is ignored', (() => { fs.mkdirSync(path.join(forkDir, 'notes'), { recursive: true }); fs.mkdirSync(path.join(forkDir, '.hidden', 'x'), { recursive: true }); return GE.gitEngineInstances(forkDir).length === 1 })())
  check('the copy is named for its OS, and a taken name is skipped', (() => { const n1 = GE.instanceNameFor(forkDir, 'Strata', NATIVE); fs.mkdirSync(path.join(forkDir, n1)); const n2 = GE.instanceNameFor(forkDir, 'Strata', NATIVE); fs.rmSync(path.join(forkDir, n1), { recursive: true }); return n1 === `Strata-${NATIVE}` && n2 === `Strata-${NATIVE}-2` })())

  const copy = path.join(forkDir, `Strata-${NATIVE}`)
  const r = await GE.cloneGitEngineFrom(win, copy, 'o/Strata')
  check('an instance is made from the other OS\'s clone', r.ok && GE.looksLikeStrataClone(copy), r.error)
  check('at the same commit and branch, with the tags', g(copy, 'rev-parse', 'HEAD') === g(win, 'rev-parse', 'HEAD') && g(copy, 'symbolic-ref', '--short', 'HEAD') === 'main' && g(copy, 'tag') === 'v1.0.0')
  check('a git engine is called by its release tag, with nothing added for commits past it', (await GE.gitVersionLabel(win)).startsWith('v1.0.0-1-g') && await GE.gitEngineVersionLabel(win) === 'v1.0.0' && await GE.gitEngineVersionLabel(copy) === 'v1.0.0')
  // A release tagged on the commit the clone is already on arrives with a fetch and renames it.
  const tagRemote = path.join(tmp, 'tag-remote'); fs.mkdirSync(tagRemote, { recursive: true })
  g(tagRemote, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(tagRemote, 'f'), '1'); g(tagRemote, 'add', '.'); g(tagRemote, 'commit', '-q', '-m', 'one'); g(tagRemote, 'tag', 'v1.0.0'); fs.writeFileSync(path.join(tagRemote, 'f'), '2'); g(tagRemote, 'commit', '-q', '-am', 'two')
  const tagLocal = path.join(tmp, 'tag-local'); g(tmp, 'clone', '-q', tagRemote, tagLocal)
  check('past the tag the clone is called by the tag alone', await GE.gitEngineVersionLabel(tagLocal) === 'v1.0.0' && (await GE.gitVersionLabel(tagLocal)).startsWith('v1.0.0-1-g'))
  g(tagRemote, 'tag', 'v1.1.0')
  const upd = await GE.updateGitEngine(tagLocal)
  check('a release tagged on the commit it is on renames it at the next update, without a restart', !upd.error && upd.updated === false && await GE.gitEngineVersionLabel(tagLocal) === 'v1.1.0' && GE.baseTagOf(await GE.gitEngineVersionLabel(tagLocal)) === 'v1.1.0', JSON.stringify(upd))
  check('with no release tag it is the short hash', await (async () => { const d = path.join(tmp, 'notag'); fs.mkdirSync(d, { recursive: true }); g(d, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(d, 'f'), '1'); g(d, 'add', '.'); g(d, 'commit', '-q', '-m', 'x'); const l = await GE.gitEngineVersionLabel(d); return l === g(d, 'rev-parse', '--short', 'HEAD') })())
  check('what the other OS\'s launcher made does not come along', !fs.existsSync(path.join(copy, '.venv')) && !fs.existsSync(path.join(copy, 'build')))
  check('the copy is this OS\'s, and found as its instance', (() => { const all = GE.gitEngineInstances(forkDir); return GE.instanceForOs(all, NATIVE)?.path === copy && all.find(i => i.path === copy).os === NATIVE })())
  check('the other OS\'s clone is left exactly as it was', fs.existsSync(path.join(win, '.venv', 'Scripts', 'python.exe')) && fs.existsSync(path.join(win, 'build', 'CMakeCache.txt')))
  check('its origin is GitHub again, not the clone it came from', g(copy, 'config', '--get', 'remote.origin.url') === 'https://github.com/o/Strata.git')
  check('it can be updated like any clone (the branch tracks origin)', g(copy, 'rev-parse', '--abbrev-ref', '@{u}') === 'origin/main')
  check('an existing folder is not overwritten', (await GE.cloneGitEngineFrom(win, copy, 'o/Strata')).ok === false)
  // a remote that is not a GitHub https one is replaced by the tracked repository's address
  g(win, 'remote', 'set-url', 'origin', 'ext::sh -c touch% /tmp/pwned')
  const copy2 = path.join(forkDir, 'Strata-copy2')
  const r2 = await GE.cloneGitEngineFrom(win, copy2, 'o/Strata')
  check('an odd remote is never copied over', r2.ok && g(copy2, 'config', '--get', 'remote.origin.url') === 'https://github.com/o/Strata.git' && !fs.existsSync('/tmp/pwned'), r2.error)
  // a failed copy leaves nothing behind
  const copy3 = path.join(forkDir, 'Strata-copy3')
  const r3 = await GE.cloneGitEngineFrom(path.join(tmp, 'no-such-clone'), copy3, 'o/Strata')
  check('a failed copy leaves no folder behind', r3.ok === false && !fs.existsSync(copy3))
  // a clone whose system cannot be told is the asker's own
  setFlavour(NATIVE); fs.writeFileSync(cfgPath, fs.readFileSync(cfgPath, 'utf8').replace(/^\s*filemode\s*=.*$/gm, ''))
  check('a clone that cannot be placed is taken as this OS\'s, and not copied from', (() => { const all = GE.gitEngineInstances(forkDir).filter(i => i.path === win); return all[0].os === null && GE.instanceForOs(all, NATIVE)?.path === win && GE.instanceToCopy(all, NATIVE) === undefined })())
})())

// -- the drafter of Hy4-Flash and Inkling-2-Mini ------------------------------
// Their setup rewrites "drafting" on every run, so nothing is saved to the run config: Off for
// Inkling goes to setup as --drafter off, and the other choices leave the family's own drafter on.
tasks.push((async () => {
  const clone = path.join(tmp, 'drafter-clone')
  fs.mkdirSync(clone, { recursive: true })
  const tags = { 'hy4-flash': 'hy4-flash-', 'inkling-2-mini': 'inkling-2-mini-', qwen: '' }
  const run = async (family, model, mode) => {
    let installs = 0
    const lines = []
    await DM.prepareDrafting({ cloneDir: clone, dataDir: tmp, family, model, mode, tags, env: {}, io: { log: l => lines.push(l) }, installOnly: async () => { installs++; return 0 } })
    return { installs, lines }
  }
  const cfgFile = (family, model) => DM.runConfigPath(clone, tags, family, model)
  fs.writeFileSync(cfgFile('inkling-2-mini', 'SQ-10'), JSON.stringify({ drafting: 'dflash2' }, null, 1))
  const results = []
  const draftModes = ['auto', 'mtp', 'dflash2', 'dfly2', 'off']
  for (const mode of draftModes) results.push(await run('inkling-2-mini', 'SQ-10', mode), await run('hy4-flash', 'SQ-96', mode))
  check('Inkling and Hy4: no install and no run config written for any drafter choice',
    results.every(r => r.installs === 0) && JSON.parse(fs.readFileSync(cfgFile('inkling-2-mini', 'SQ-10'), 'utf8')).drafting === 'dflash2' && !fs.existsSync(cfgFile('hy4-flash', 'SQ-96')))
  const hy4Off = await run('hy4-flash', 'SQ-96', 'off')
  check('Hy4: Off says it cannot be applied; Inkling and the other choices say nothing',
    hy4Off.lines.length === 1 && /cannot be applied/.test(hy4Off.lines[0]) && results.filter((r, i) => i !== draftModes.indexOf('off') * 2 + 1).every(r => r.lines.length === 0))
  check('setup gets --drafter off for Inkling only', JSON.stringify(DM.setupDrafterArgs('inkling-2-mini', 'off')) === '["--drafter","off"]' &&
    ['dspark', 'dfly2', 'auto', 'mtp', 'dflash2'].every(m => DM.setupDrafterArgs('inkling-2-mini', m).length === 0) &&
    DM.setupDrafterArgs('hy4-flash', 'off').length === 0 && DM.setupDrafterArgs('coder', 'off').length === 0)
  // other families are unchanged: Auto still goes back to Auto, a missing config still installs for a saved choice
  fs.writeFileSync(cfgFile('qwen', 'IQ3_S'), JSON.stringify({ drafting: 'dflash2' }, null, 1))
  await run('qwen', 'IQ3_S', 'auto')
  check('Qwen family: Auto still puts a saved choice back', JSON.parse(fs.readFileSync(cfgFile('qwen', 'IQ3_S'), 'utf8')).drafting === 'auto' && (await run('qwen', 'NEW', 'mtp')).installs === 1)
})())

// -- run scripts of a deleted Template ---------------------------------------
{
  const cloneA = path.join(tmp, 'cl-a'), cloneB = path.join(tmp, 'cl-b')
  const tags = { 'hy4-flash': 'hy4-flash-', qwen: '' }
  for (const c of [cloneA, cloneB]) {
    fs.mkdirSync(path.join(c, 'terminal'), { recursive: true })
    fs.writeFileSync(path.join(c, 'terminal', 'setup.py'), '')
  }
  const touch = (c, n) => fs.writeFileSync(path.join(c, 'terminal', n), '')
  const has = (c, n) => fs.existsSync(path.join(c, 'terminal', n))
  const tpl = (family, model, key, extra = {}) => ({ engine: 'strata', backendKey: key, args: { '--family': family, '--model': model }, ...extra })
  const input = (deleted, remaining) => ({ deleted, remaining, resolve: r => (r.backendKey === 'a' ? cloneA : r.backendKey === 'b' ? cloneB : null), tagsOf: () => tags })
  for (const c of [cloneA, cloneB]) { touch(c, 'run-hy4-flash-sq-64.sh'); touch(c, 'run-hy4-flash-sq-64.bat'); touch(c, 'run-iq3_s.sh'); touch(c, 'strata-hy4-flash-sq-64.json') }

  const gone = CL.removeStrataRunScripts(input(tpl('hy4-flash', 'SQ-64', 'a'), [tpl('hy4-flash', 'SQ-64', 'b'), { engine: 'llama.cpp', args: {} }]))
  check('deleting a Template removes its run scripts on its own clone only', gone.length === 2 && !has(cloneA, 'run-hy4-flash-sq-64.sh') && !has(cloneA, 'run-hy4-flash-sq-64.bat') && has(cloneB, 'run-hy4-flash-sq-64.sh'))
  check('the run config and other models\' scripts stay', has(cloneA, 'strata-hy4-flash-sq-64.json') && has(cloneA, 'run-iq3_s.sh'))
  const kept = CL.removeStrataRunScripts(input(tpl('qwen', 'IQ3_S', 'a'), [tpl('qwen', 'iq3_s', 'a')]))
  check('another Template with the same model on the same clone keeps the script', kept.length === 0 && has(cloneA, 'run-iq3_s.sh'))
  const parked = CL.removeStrataRunScripts(input({ engine: 'llama.cpp', args: {}, engineValues: { strata: { args: { '--family': 'qwen', '--model': 'IQ3_S' }, backendKey: 'a' } } }, []))
  check('values parked while another engine is chosen count too', parked.length === 1 && !has(cloneA, 'run-iq3_s.sh'))
  check('no family, no model, an unknown family or an unresolved clone removes nothing',
    CL.removeStrataRunScripts(input({ engine: 'strata', backendKey: 'a', args: {} }, [])).length === 0 &&
    CL.removeStrataRunScripts(input(tpl('nope', 'X', 'a'), [])).length === 0 &&
    CL.removeStrataRunScripts(input(tpl('hy4-flash', 'SQ-64', 'zzz'), [])).length === 0 && has(cloneB, 'run-hy4-flash-sq-64.sh'))
  check('a llama.cpp Template removes nothing', CL.removeStrataRunScripts(input({ engine: 'llama.cpp', args: { '--family': 'qwen', '--model': 'IQ3_S' } }, [])).length === 0)
  check('a failing delete does not throw', CL.removeStrataRunScripts({ ...input(tpl('hy4-flash', 'SQ-64', 'b'), []), remove: () => { throw new Error('locked') } }).length === 0)
}

// -- custom builds --------------------------------------------------------------
{
  const on = { kind: 'layout', customBuilds: true }
  const src = (m, info, args = {}) => S.strataLaunchSource(m, info, args)
  check('custom: a file the engine installs is found in its folder', JSON.stringify(src('/m/q/a-00001-of-00003.gguf', { kind: 'known', customBuilds: true })) === JSON.stringify({ ggufDir: '/m/q', customLabel: null }))
  check('custom: a file of the same layout runs as a build named after the file',
    src('/m/q/My-Tune-00001-of-00003.gguf', on).ggufDir === '/m/q/My-Tune-00001-of-00003.gguf' && src('/m/q/My-Tune-00001-of-00003.gguf', on).customLabel === 'My-Tune' && src('/m/p/Tune.strata', on).customLabel === 'Tune')
  check('custom: a name given in the Template wins, even for a known file', src('/m/q/a.gguf', { kind: 'known', customBuilds: true }, { '--custom-label': ' Mine ' }).customLabel === 'Mine')
  check('custom: an engine without --custom-label keeps getting the folder', src('/m/q/a.gguf', { kind: 'layout' }, { '--custom-label': 'x' }).customLabel === null && src('/m/q/a.gguf', { kind: 'layout' }).ggufDir === '/m/q' && src('/m/q/a.gguf', undefined).customLabel === null)
  check('custom: other verdicts are left as they were', ['untested', 'unverified', 'no'].every(kind => src('/m/q/a.gguf', { kind, customBuilds: true }).customLabel === null))
  const argv = S.buildStrataArgv({ ggufDir: '/m/q/a.gguf', customLabel: 'My Tune', family: 'qwen', model: 'Q4', port: 8080, args: { '--custom-label': 'ignored', '--parallel': 3 } }).argv
  check('custom: the name is sent once, after the file', argv.filter(a => a === '--custom-label').length === 1 && argv[argv.indexOf('--custom-label') + 1] === 'My Tune' && argv[argv.indexOf('--gguf-dir') + 1] === '/m/q/a.gguf' && argv.includes('--parallel'), argv.join(' '))
  check('custom: no name, none sent', !S.buildStrataArgv({ ggufDir: '/m/q', family: 'qwen', model: 'Q4', port: 8080, args: {} }).argv.includes('--custom-label'))
  check('parallel: any count is sent as it is', S.buildStrataArgv({ ggufDir: '/m/q', family: 'qwen', model: 'Q4', port: 8080, args: { '--parallel': 200 } }).argv.join(' ').includes('--parallel 200'))

  tasks.push((async () => {
    const clone = path.join(tmp, 'custom-clone'); fs.mkdirSync(clone, { recursive: true })
    const tags = { qwen: '' }
    const official = DM.runConfigPath(clone, tags, 'qwen', 'Q4')
    fs.writeFileSync(official, JSON.stringify({ drafting: 'mtp' }))
    const source = path.join(tmp, 'models', 'My-Tune.gguf')
    const own = path.join(clone, 'strata-custom-my-tune.json')
    const other = path.join(clone, 'strata-custom-other.json')
    fs.writeFileSync(other, JSON.stringify({ custom: true, custom_source: path.join(tmp, 'models', 'Other.gguf'), drafting: 'mtp' }))
    check('custom: a build\'s run config is found by the file it runs', DM.customRunConfigPath(clone, source) === null)
    let installs = 0
    const lines = []
    const prep = mode => DM.prepareDrafting({ cloneDir: clone, dataDir: tmp, family: 'qwen', model: 'Q4', mode, tags, env: {}, customSource: source, io: { log: l => lines.push(l) },
      installOnly: async () => { installs++; fs.writeFileSync(own, JSON.stringify({ custom: true, custom_source: source, drafting: 'auto' })); return 0 } })
    await prep('auto')
    check('custom: Auto with no run config yet installs nothing', installs === 0 && !fs.existsSync(own))
    await prep('dflash2')
    check('custom: the drafter is saved to the build\'s own run config, made by a first install',
      installs === 1 && JSON.parse(fs.readFileSync(own, 'utf8')).drafting === 'dflash2' && DM.customRunConfigPath(clone, source) === own, lines.join(' | '))
    check('custom: the official run config and another build\'s are left alone', JSON.parse(fs.readFileSync(official, 'utf8')).drafting === 'mtp' && JSON.parse(fs.readFileSync(other, 'utf8')).drafting === 'mtp')
    await prep('off')
    check('custom: a later choice is saved to the same file, with no second install', installs === 1 && JSON.parse(fs.readFileSync(own, 'utf8')).drafting === 'off')
  })())
}

// -- .strata packs -------------------------------------------------------------
{
  const zlib = require('zlib')
  const SP = bundle('src/shared/strataPack.ts', 'strataPackShared')
  const MP = bundle('src/main/strataPack.ts', 'strataPackMain')
  const dir = fs.mkdtempSync(path.join(tmp, 'packs-'))

  // A stored-block zstd frame: what Strata's own tests write.
  function storedFrame(buf) {
    const hdr = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x00])
    const blocks = []
    for (let i = 0; i < buf.length || i === 0; i += 131072) {
      const chunk = buf.subarray(i, i + 131072)
      const last = i + 131072 >= buf.length ? 1 : 0
      const h = Buffer.alloc(3)
      h.writeUIntLE((chunk.length << 3) | (0 << 1) | last, 0, 3)
      blocks.push(h, chunk)
    }
    return Buffer.concat([hdr, ...blocks])
  }
  function makePack(name, manifest, { k16 = false, frame = storedFrame, pad = 0, sizes = {} } = {}) {
    const body = frame(Buffer.from(JSON.stringify(manifest), 'utf8'))
    const off = k16 ? 16384 : 4096
    const head = Buffer.alloc(off)
    Buffer.from([0x53, 0x54, 0x52, 0x41, 0x54, 0x41, 0x00, 0x01]).copy(head, 0)
    head.writeUInt32LE(1, 8); head.writeUInt16LE(0, 12); head.writeUInt16LE(6, 14)
    const base = k16 ? 0x20 : 0x10
    if (k16) head.writeUInt16LE(7, 0x10)
    // Sections 1 to 5 follow the manifest, each on a page boundary; `sizes` gives the ones that exist.
    let next = Math.ceil((off + body.length) / off) * off
    const data = []
    for (let i = 0; i < 6; i++) {
      const o = base + 64 * i
      if (i === 0) { head.writeBigUInt64LE(BigInt(off), o); head.writeBigUInt64LE(BigInt(body.length), o + 8) }
      else if (sizes[i]) {
        head.writeBigUInt64LE(BigInt(next), o); head.writeBigUInt64LE(BigInt(sizes[i]), o + 8)
        data.push(Buffer.alloc(next - off - body.length - data.reduce((a, b) => a + b.length, 0)), Buffer.alloc(sizes[i]))
        next = Math.ceil((next + sizes[i]) / off) * off
      }
      head.writeUInt32LE(i, o + 48)
    }
    const p = path.join(dir, name)
    fs.writeFileSync(p, Buffer.concat([head, body, ...data, Buffer.alloc(pad)]))
    return p
  }
  const inkling = { arch: 'inkling2_loop', chat_template: '{{ messages }}', config: { model_type: 'inkling2', text_config: { num_hidden_layers: 24, hidden_size: 2304, max_position_embeddings: 32768, num_experts: 128, num_key_value_heads: 4, num_attention_heads: 16 } } }
  const hy4 = { arch: 'hy4flash', config: { model_type: 'hy_v4' } }

  check('pack: .strata files are found by extension and told apart by role',
    SP.isStrataPackFile('/m/A.STRATA') && !SP.isStrataPackFile('/m/a.gguf') &&
    SP.strataPackRole('Hy4-Flash-Vision.strata') === 'vision' && SP.strataPackRole('Hy4-Flash-Engram-Q8.strata') === 'engram' &&
    SP.strataPackRole('Hy4-Flash-SQ-64.strata') === 'model' && SP.strataPackRole('Inkling-2-Mini-Vision-v2.strata') === 'vision')

  tasks.push((async () => {
    {
      // Section 1 holds the dense weights and Section 4 the expert bodies: the weights come from the section table alone.
      for (const k16 of [false, true]) {
        const r = await MP.readStrataPack(makePack(`w${k16 ? 16 : 4}.strata`, inkling, { k16, sizes: { 1: 8192, 4: 40960 } }))
        const w = r.header && SP.strataPackWeights(r.header)
        check(`pack: weights are read from Section 1 and Section 4 (${k16 ? '16k' : '4k'} layout)`,
          !r.problem && r.header.sections.length === 6 && r.header.sections[1].length === 8192 && r.header.sections[4].length === 40960 &&
          w && w.source === 'pack' && w.denseBytes === 8192 && w.expertBytes === 40960 && r.header.sections[4].offset > r.header.sections[1].offset, JSON.stringify([r.problem, w]))
      }
      const bare = await MP.readStrataPack(makePack('bare.strata', inkling))
      check('pack: a file without dense and expert sections (a Vision pack) has no weights', bare.header && SP.strataPackWeights(bare.header) === null)
    }
    const a = await MP.readStrataPack(makePack('a4k.strata', inkling))
    check('pack: a 4 KiB layout header and a stored manifest are read', a.header?.layout === '4k' && a.manifest?.arch === 'inkling2_loop' && a.problem === null, a.problem)
    const b = await MP.readStrataPack(makePack('b16k.strata', hy4, { k16: true }))
    check('pack: a 16 KiB layout header is read', b.header?.layout === '16k' && b.manifest?.arch === 'hy4flash' && b.problem === null, b.problem)
    if (typeof zlib.zstdCompressSync === 'function') {
      const c = await MP.readStrataPack(makePack('c.strata', inkling, { frame: buf => zlib.zstdCompressSync(buf) }))
      check('pack: a zstd-compressed manifest is read', c.manifest?.chat_template === '{{ messages }}' && c.problem === null, c.problem)
    } else skip('pack: a zstd-compressed manifest is read (this Node has no zstd)')
    const noZ = await MP.readStrataPack(makePack('d.strata', inkling, { frame: () => Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x00, 0x05, 0x00, 0x00, 1, 2, 3, 4, 5]) }))
    check('pack: a manifest that will not decode leaves the header read and says why', noZ.header !== null && noZ.manifest === null && !!noZ.problem && !noZ.notAPack)
    const junk = path.join(dir, 'junk.strata'); fs.writeFileSync(junk, Buffer.alloc(8192, 7))
    const j = await MP.readStrataPack(junk)
    check('pack: a file with another header is not a pack', j.notAPack === true && j.header === null)
    const trunc = path.join(dir, 'trunc.strata'); fs.writeFileSync(trunc, fs.readFileSync(path.join(dir, 'a4k.strata')).subarray(0, 4200))
    const t = await MP.readStrataPack(trunc)
    check('pack: a cut-off download is a problem, not a crash', t.manifest === null && !!t.problem)
    const e = await MP.readStrataPack(path.join(dir, 'missing.strata'))
    check('pack: a missing file is a problem, not a crash', e.manifest === null && !!e.problem)
  })())

  check('pack: the family comes from the manifest, else the name, else the size',
    SP.strataPackFamily(inkling) === 'inkling-2-mini' && SP.strataPackFamily(hy4) === 'hy4-flash' && SP.strataPackFamily({ arch: 'llama' }) === null &&
    SP.strataPackFamilyFromHints('Hy4-Flash-X.strata', 1) === 'hy4-flash' && SP.strataPackFamilyFromHints('x.strata', 60e9) === 'hy4-flash' &&
    SP.strataPackFamilyFromHints('x.strata', 15e9) === 'inkling-2-mini' && SP.strataPackFamilyFromHints('x.strata', 40e9) === null)
  check('pack: the build comes from the name, else the size',
    SP.strataPackBuild('hy4-flash', 'Hy4-Flash-SQ-96.strata', 1).model === 'SQ-96' && SP.strataPackBuild('hy4-flash', 'my.strata', 114e9).model === 'SQ-128' &&
    SP.strataPackBuild('hy4-flash', 'my.strata', 70e9).model === 'SQ-64' && !SP.strataPackBuild('hy4-flash', 'my.strata', 70e9).byName &&
    SP.strataPackBuild('inkling-2-mini', 'Inkling-2-Mini-SQv2-20.strata', 1).model === 'SQ-20' && SP.strataPackBuild('inkling-2-mini', 'a-sq-15.strata', 1).byName &&
    SP.strataPackBuild('inkling-2-mini', 'my.strata', 18e9).model === 'SQ-20' && SP.strataPackBuild('inkling-2-mini', 'my.strata', 13e9).model === 'SQ-15' && SP.strataPackBuild('inkling-2-mini', 'my.strata', 5e9).model === 'SQ-10')
  const base = n => SP.strataPackBaseline({ name: n, size: 62030467072, family: 'hy4-flash' })
  check('pack: a published name is a known build, any other name a custom build, no family is unverified',
    base('Hy4-Flash-SQ-64.strata').kind === 'known' && base('Hy4-Flash-SQ-64.strata').model === 'SQ-64' &&
    base('my-tune.strata').kind === 'layout' && base('my-tune.strata').family === 'hy4-flash' &&
    SP.strataPackBaseline({ name: 'x.strata', size: 1, family: null }).kind === 'unverified')
  check('pack: the manifest gives the Models tab its facts', (() => {
    const m = SP.strataPackMetadata(inkling)
    return m.architecture === 'inkling2_loop' && m.blockCount === 24 && m.hiddenSize === 2304 && m.contextLength === 32768 && m.expertCount === 128 && m.kvHeads === 4 && m.headCount === 16 && m.chatTemplate === '{{ messages }}'
  })() && SP.strataPackMetadata({}).blockCount === null)

  // The engine's own reading, as `strata.py models import FILE --plan --json` prints it.
  const planJson = (ok, cand, extra = {}) => JSON.stringify({ schema_version: 1, ok, plan: { candidate_selection: cand, custom: !!(cand && cand.custom), messages: [], plain_issues: [], issues: [], missing_shards: [], ...extra } })
  const known = SP.parseStrataImportPlan(planJson(true, { family: 'hy4-flash', model: 'SQ-64', custom: false }))
  const custom = SP.parseStrataImportPlan('warming up\n' + planJson(true, { family: 'ornith', model: 'Q6_K', custom: true, suggested_label: 'tune' }, { messages: ['Not exactly a tested build.'] }))
  const refused = SP.parseStrataImportPlan(planJson(false, null, { messages: ['This model type is not supported.'], plain_issues: ['x.gguf: unsupported'] }))
  const shards = SP.parseStrataImportPlan(planJson(false, null, { missing_shards: ['m-00002.gguf'] }))
  check('plan: the engine\'s answer becomes a verdict',
    SP.strataVerdictFromPlan(known).kind === 'known' && SP.strataVerdictFromPlan(known).model === 'SQ-64' &&
    SP.strataVerdictFromPlan(custom).kind === 'layout' && SP.strataVerdictFromPlan(custom).detail === 'Not exactly a tested build.' && custom.label === 'tune' &&
    SP.strataVerdictFromPlan(refused).kind === 'no' && SP.strataVerdictFromPlan(refused).detail === 'This model type is not supported.' &&
    SP.strataVerdictFromPlan(shards).kind === 'unverified')
  check('plan: output that is not a plan is no answer', SP.parseStrataImportPlan('') === null && SP.parseStrataImportPlan('usage: strata models import') === null && SP.parseStrataImportPlan('{"x":1}') === null && SP.parseStrataImportPlan('{ nope') === null)
  check('plan: an engine that cannot run the command gives no answer', MP.strataImportPlan(dir, path.join(dir, 'a4k.strata')) instanceof Promise)
  tasks.push(MP.strataImportPlan(dir, path.join(dir, 'a4k.strata')).then(r => check('plan: no environment means no answer, not an error', r === null)))

  // Against a Strata clone: its own readers see the same files the same way.
  if (hasStrata) {
    const py = process.platform === 'win32' ? 'python' : 'python3'
    const run = code => { try { return execFileSync(py, ['-c', code], { cwd: strataDir, encoding: 'utf8', timeout: 120000 }).trim() } catch { return null } }
    const cases = [{ arch: 'inkling2_loop' }, { arch: 'hy4flash', config: { model_type: 'hy_v4' } }, { config: { model_type: 'inkling2' } }, { config: { architectures: ['HunyuanV4'] } }, { arch: 'llama' }, {}]
    const want = run(`import json;from strata_control.strata_manifest import family_of_manifest as f;print(json.dumps([f(m) for m in json.loads(${JSON.stringify(JSON.stringify(cases))})]))`)
    if (want === null) skip('pack: family_of_manifest agrees with Strata (its Python did not run)')
    else check('pack: family_of_manifest agrees with Strata', JSON.stringify(cases.map(SP.strataPackFamily)) === JSON.stringify(JSON.parse(want)), want)
    const hints = [['Hy4-Flash-x.strata', 1], ['inkling.strata', 99e9], ['x.strata', 45e9], ['x.strata', 44.9e9], ['x.strata', 30e9], ['x.strata', 30.1e9]]
    const wantH = run(`import json;from strata_control.strata_manifest import family_from_hints as f;print(json.dumps([f(n,int(s)) for n,s in json.loads(${JSON.stringify(JSON.stringify(hints))})]))`)
    if (wantH === null) skip('pack: family_from_hints agrees with Strata (its Python did not run)')
    else check('pack: family_from_hints agrees with Strata', JSON.stringify(hints.map(([n, s]) => SP.strataPackFamilyFromHints(n, s))) === JSON.stringify(JSON.parse(wantH)), wantH)
    const sizes = [['Inkling-2-Mini-SQv2-20.strata', 1], ['x-sq-15.strata', 1], ['x_sq_10.strata', 1], ['x.strata', 17e9], ['x.strata', 16.9e9], ['x.strata', 12e9], ['x.strata', 11.9e9]]
    const wantB = run(`import json;from strata_control.models import _inkling_build_for_bytes as f;print(json.dumps([f(int(s),n) for n,s in json.loads(${JSON.stringify(JSON.stringify(sizes))})]))`)
    if (wantB === null) skip('pack: the Inkling build rule agrees with Strata (its Python did not run)')
    else check('pack: the Inkling build rule agrees with Strata', JSON.stringify(sizes.map(([n, s]) => SP.strataPackBuild('inkling-2-mini', n, s).model)) === JSON.stringify(JSON.parse(wantB)), wantB)
    const files = run(`import json;from strata_control import hy4_family as h;print(json.dumps({k:v[0] for k,v in h.FILES.items() if k.endswith('.strata') and 'Engram' not in k and 'Vision' not in k}))`)
    if (files === null) skip('pack: the Hy4-Flash builds agree with Strata (its Python did not run)')
    else {
      const f = JSON.parse(files)
      check('pack: the Hy4-Flash builds agree with Strata', Object.keys(f).length === 3 && Object.entries(f).every(([n, bytes]) => SP.strataPackBuild('hy4-flash', n, bytes).model === n.replace(/^Hy4-Flash-|\.strata$/g, '') && SP.strataPackBuild('hy4-flash', 'x.strata', bytes).model === n.replace(/^Hy4-Flash-|\.strata$/g, '')), files)
    }
    const real = run(`import sys,json;sys.path.insert(0,'tests/terminal');import strata_fixtures as f;import pathlib;d=pathlib.Path(${JSON.stringify(dir)});(d/'Hy4-Flash-SQ-64.strata').write_bytes(f.hy4_strata());(d/'Inkling-2-Mini-SQ-15.strata').write_bytes(f.inkling_strata());(d/'k16.strata').write_bytes(f.hy4_strata(k16=True));print('ok')`)
    if (real !== 'ok') skip('pack: Strata\'s own test packs are read (its fixtures did not run)')
    else tasks.push((async () => {
      const h = await MP.readStrataPack(path.join(dir, 'Hy4-Flash-SQ-64.strata'))
      const i = await MP.readStrataPack(path.join(dir, 'Inkling-2-Mini-SQ-15.strata'))
      const k = await MP.readStrataPack(path.join(dir, 'k16.strata'))
      check('pack: Strata\'s own test packs are read, in both layouts', !h.problem && !i.problem && !k.problem && k.header.layout === '16k' &&
        SP.strataPackFamily(h.manifest) === 'hy4-flash' && SP.strataPackFamily(i.manifest) === 'inkling-2-mini', [h.problem, i.problem, k.problem].join('|'))
    })())
  } else skip('pack: constants and readers agree with Strata')
}

function finish() {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed')
  process.exit(failed ? 1 : 0)
}
Promise.all(tasks).then(finish)
