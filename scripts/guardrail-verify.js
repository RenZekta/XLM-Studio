// Verifies the Model Loading Guardrail (Overrides > Model Loading Guardrails): the
// reserve shrinks every pool the app budgets memory with, and nothing keeps the
// retired modes (off/relaxed/balanced/strict/custom) or the dead pre-launch check.
//
//   node scripts/guardrail-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guardrail-'))
function bundle(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error', external: ['electron'] })
  return require(out)
}
const R = bundle('src/shared/ramReserve.ts', 'reserve')
// The real estimator modules load in node (react and the store initialize,
// nothing runs); the store reads localStorage on load, hence the shim.
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
const V = bundle('src/renderer/src/hooks/useVramBudget.ts', 'budget')
const K = bundle('src/shared/cardContext.ts', 'ctx')
const E = bundle('src/main/engineLimits.ts', 'limits')
const read = p => fs.readFileSync(path.join(root, p), 'utf8')
const ipc = read('src/main/ipc.ts')

// ----- the reserve arithmetic -----
const f = R.reservedSystemRam
check('both figures shrink by the reserve', JSON.stringify(f({ totalRAMMB: 65536, freeRAMMB: 30000 }, 4)) === JSON.stringify({ totalRAMMB: 61440, freeRAMMB: 25904 }))
check('half-GB values land on 512 MB', JSON.stringify(f({ totalRAMMB: 16384, freeRAMMB: 8000 }, 0.5)) === JSON.stringify({ totalRAMMB: 15872, freeRAMMB: 7488 }))
check('a reserve above the pool floors at 0, never negative', JSON.stringify(f({ totalRAMMB: 4096, freeRAMMB: 100 }, 8)) === JSON.stringify({ totalRAMMB: 0, freeRAMMB: 0 }))
check('no reserve means the raw pool', JSON.stringify(f({ totalRAMMB: 4096, freeRAMMB: 100 }, 0)) === JSON.stringify({ totalRAMMB: 4096, freeRAMMB: 100 }))
check('an unknown machine stays unknown', f(null, 4) === null && f(undefined, 4) === null)
check('a missing setting falls back to the 0.5 GB default', JSON.stringify(f({ totalRAMMB: 16384, freeRAMMB: 8000 })) === JSON.stringify({ totalRAMMB: 15872, freeRAMMB: 7488 }))

// ----- the consumers really shrink their answer on the reserved pool -----
// A machine right at the edge: 33100 MB free RAM, a 28.5-31.3 GB model. The
// reserve must cost tokens; a delta of 0 on all these means the estimators
// stopped reading the pool they are handed.
const edgeMeta = { blockCount: 24, headCountKv: 1, keyLength: 32, valueLength: 32, contextLength: 262144 }
const moeCtx = freeMB => V.estimateMoeDefaultContext({ meta: edgeMeta, modelSizeMB: 31300, kvQuantType: 'f16', kvQuantTypeV: 'f16',
  freeVRAMMB: 0, freeRAMMB: freeMB, vramOverheadMB: 0, ramOverheadMB: 1024, fallback: 4096, cap: 262144 })
check('the MoE quick context shrinks with the reserve', moeCtx(33100) > moeCtx(f({ totalRAMMB: 100000, freeRAMMB: 33100 }, 0.5).freeRAMMB))
const autoFit = freeMB => V.computeAutoFillContext({ meta: edgeMeta, modelSizeMB: 28500, maxLayers: 24, maxContext: 262144,
  kvQuantType: 'f16', kvQuantTypeV: 'f16', freeVRAMMB: 0, freeRAMMB: freeMB, ramOverheadMB: 1024 })
check('the AutoFit context recommendation shrinks with the reserve', autoFit(33100).context > autoFit(f({ totalRAMMB: 100000, freeRAMMB: 33100 }, 0.5).freeRAMMB).context)
check('a card expression sees the reserved pool', K.buildSystemContext('win32', f({ totalRAMMB: 32768, freeRAMMB: 28672 }, 0.5), null, null).ram.freeMB === 28160)

// ----- the runtime limiter on top (Linux cgroup memory.high, Windows working set) -----
check('the runtime limit keeps off the reserve', E.limitBytesOrNull(16384, 0.5) === 16642998272)
check('reserve 0 switches the runtime limit off', E.limitBytesOrNull(16384, 0) === null)
check('a reserve at or above the machine yields no limit', E.limitBytesOrNull(512, 1) === null && E.limitBytesOrNull(512, 0.5) === null)
check('a missing setting still limits at the default', E.limitBytesOrNull(16384) === 16642998272)
const limits = read('src/main/engineLimits.ts')
check('the runtime limiter starts where the engine spawns', ipc.includes('applyEngineMemoryLimit(proc.pid, s.modelDefaults?.guardrailFreeGB'))
check('the Linux limiter uses the soft limit and moves the engine into the cgroup', limits.includes("memory.high") && limits.includes("cgroup.procs"))
check('the Windows limiter trims the working set', limits.includes('MaxWorkingSet64'))
check('macOS stays on the planning reserve alone', /process\.platform === 'darwin'/.test(limits))

// ----- the setting exists end to end -----
const store = read('src/renderer/src/store/useStore.ts')
const overrides = read('src/renderer/src/components/OverridesView.tsx')
const strata = read('src/renderer/src/hooks/useStrataEditor.ts')
check('the store and main share the guardrailFreeGB default of 0.5', store.includes('guardrailFreeGB: 0.5') && ipc.includes('guardrailFreeGB: 0.5'))
check('settings load keeps a saved value', ipc.includes('data.modelDefaults?.guardrailFreeGB ?? DEFAULT_SETTINGS.modelDefaults!.guardrailFreeGB'))
check('Overrides draws the slider with half-GB steps down to off', overrides.includes('min={0}') && overrides.includes('step={0.5}') && overrides.includes('Leave free RAM') && overrides.includes("'Off'"))
check('the Strata banner compares the plan against the usable pool', strata.includes('above the ${ramGb.toFixed(0)} GB usable'))

// ----- every budget sees the reserve, displays do not -----
const pools = [
  ['src/renderer/src/hooks/useVramBudget.ts', 'reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB)'],
  ['src/renderer/src/hooks/useStrataEditor.ts', 'reservedSystemRam(systemRam, guardrailReserveGB)'],
  ['src/renderer/src/hooks/useCardContext.ts', 'reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB)'],
  ['src/renderer/src/hooks/useCmdEditor.tsx', 'reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB)'],
  ['src/renderer/src/components/CmdParamsEditor.tsx', 'reservedSystemRam(systemRam, modelDefaults.guardrailFreeGB)'],
  ['src/main/ipc.ts', 'reservedSystemRam(ram, o.settings.modelDefaults?.guardrailFreeGB)'],
  ['src/main/mcpControl.ts', 'reservedSystemRam(ram, st?.modelDefaults?.guardrailFreeGB)']
]
for (const [file, call] of pools) {
  check(`${file} budgets with the reserved pool`, read(file).includes(call))
}
check('the raw pool stays for display', read('src/renderer/src/hooks/useVramBudget.ts').includes('totalRAMMB: systemRam?.totalRAMMB || 0'))

// ----- the retired design is gone -----
const src = []
;(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(ts|tsx)$/.test(e.name)) src.push([p, fs.readFileSync(p, 'utf8')])
  }
})(path.join(root, 'src'))
for (const dead of ['guardrailMode', 'customMaxSizeGB', 'check-model-loading-guardrail', 'checkModelLoadingGuardrail']) {
  const hits = src.filter(([, t]) => t.includes(dead)).map(([p]) => path.relative(root, p))
  check(`nothing references ${dead}`, hits.length === 0, hits.join(', '))
}

process.exit(failed ? 1 : 0)
