// Checks the Radiance memory calculator: node scripts/radiance-memory-verify.js
const path = require('path'), os = require('os'), fs = require('fs')
const esbuild = require('esbuild')
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'radmem-')), 'm.js')
esbuild.buildSync({ entryPoints: [path.join(__dirname, '../src/shared/radianceMemory.ts')], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
const M = require(out)

let failed = 0
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}`); if (!ok) failed++ }
const MiB = 1024 * 1024, GiB = 1024 * MiB
const w = (name, bytes, layer = -1, expert = -1) => ({ name, bytes, layer, expert })

// Two layers: one attention with 4 experts, one recurrent. Numeric text is what a converter copies from config.json.
const hybrid = M.summarizeRadiance([
  w('token_embd.weight', 100), w('output.weight', 200), w('v.blk.0.attn_q.weight', 50),
  w('blk.0.attn_q.weight', 10, 0), w('blk.1.ssm_in.weight', 20, 1), w('blk.2.attn_q.weight', 7, 2),
  ...[0, 1, 2, 3].map(e => w(`blk.0.ffn_up_exps.${e}.weight`, 1000, 0, e))
], { n_layers: 2, n_embd: 64, n_head: 4, n_head_kv: 2, head_dim: 16, n_expert: 4, n_ctx_train: 4096,
  linear_num_value_heads: '8', linear_value_head_dim: '64', linear_key_head_dim: '64', linear_num_key_heads: '4', linear_conv_kernel_dim: '4' })
check('classes: experts, tower, drafter layer, embedding', hybrid.experts === 4000 && hybrid.expertUnit === 1000 && hybrid.tower === 50 && hybrid.drafter === 7 && hybrid.embedding === 100 && hybrid.trunk === 230)
check('KV values per token come from attention layers only', hybrid.kvElems === 1 * 2 * (16 + 16) && hybrid.kvVectors === 4)
check('recurrent state of the linear layer', hybrid.stateBytes === 8 * 64 * 64 * 4 + 3 * (8 * 64 + 2 * 4 * 64) * 2)
check('int8 KV is half of bf16 plus a scale per head vector', M.kvBytesPerToken(hybrid, 'bf16') === 128 && M.kvBytesPerToken(hybrid, 'i8') === 72)

const settings = { context: 32768, kvType: 'i8', stateType: 'f32', sequences: 4, batchTokens: 2048, tp: 1, gpuMemoryMB: 0, gpuHeadroomMB: 0, hostHeadroomMB: 0, prefixCacheMB: 0, drafter: true, tower: 'vram', embeddingInVram: false, snapshots: -1 }
const hw = { cardMB: 32768, cardFreeMB: null, ramMB: 131072, ramFreeMB: null }
const model = (over) => ({ ...hybrid, trunk: 2 * GiB, tower: 0, drafter: 0, experts: 0, expertUnit: 0, expertSpare: 0, layerMax: GiB, layers: 40, kvElems: 40 * 1024, kvVectors: 320, stateBytes: 0, embd: 4096, vocab: 150000, ...over })
const moe = model({ experts: 60 * GiB, expertUnit: 16 * MiB, expertSpare: 544 * MiB })
const p = M.planRadiance(moe, settings, hw)
check('MoE larger than VRAM: a pool over the spill, no layer offload', p.hostPoolMB > p.spillMB && p.spillMB > 30000 && !p.offloadLayers && !p.diskMB)
check('two cards need a smaller pool', M.planRadiance(moe, { ...settings, tp: 2 }, hw).hostPoolMB < p.hostPoolMB)
const fits = M.planRadiance(model({}), settings, hw)
check('a model that fits needs no pool', fits.hostPoolMB === 0 && fits.spillMB === 0 && !fits.offloadLayers)
const dense = M.planRadiance(model({ trunk: 60 * GiB }), settings, hw)
check('dense model larger than VRAM: layer offload and a pool', dense.offloadLayers && dense.hostPoolMB > dense.spillMB && dense.spillMB > 30000)
check('fewer sequences keep more layers on the card', M.planRadiance(model({ trunk: 60 * GiB }), { ...settings, sequences: 1 }, hw).spillMB < dense.spillMB)
const short = M.planRadiance(moe, settings, { ...hw, ramMB: 24576 })
check('short of RAM: what is left goes to disk', short.diskMB > 0 && !short.noRam && short.hostPoolMB > 0)
check('no RAM to pin is said, not planned around', M.planRadiance(moe, settings, { ...hw, ramMB: 4096 }).noRam)

// Mistral Large 5 layout: sparse attention, its own recurrent mixers, drafter experts, a v. tower.
const ml5 = M.summarizeRadiance([
  w('v.blk.0.attn_q.weight', 30), w('blk.0.attn_idx_qnorm.weight', 1, 0), w('blk.1.attn_read.weight', 2, 1),
  w('blk.0.ffn_up_exps.0.weight', 100, 0, 0), w('mtp.blk.0.attn_idx_qnorm.weight', 1, 2), w('mtp.blk.0.ffn_up_exps.0.weight', 60, 2, 0)
], { n_layers: 2, n_embd: 64, 'gdp.n_qk_heads': 24, 'gdp.v_head_dim': 64, 'gdp.qk_head_dim': 128 }, 'mistrallarge5')
check('sparse layers, drafter experts and the tower are told apart', ml5.sparse === 1 && ml5.sparseDraft === 1 && ml5.experts === 100 && ml5.draftExperts === 60 && ml5.tower === 30)
check('recurrent state and snapshot of one layer', ml5.stateBytes === 2.25 * 24 * 64 * 128 * 4 && ml5.snapshotBytes === 1.25 * 24 * 64 * 128 * 4)
check('Mistral 5 and DeepSeek 4.1 take fp8, not int8', !M.kvTypes('mistrallarge5').includes('i8') && M.kvTypes('deepseek41').includes('fp8') && M.kvTypes('qwen35moe').includes('i8'))

// Measured on a 16 GB Radeon RX 9070 XT with 62.7 GB of RAM and a 50 GB TTM limit (Mistral 5 nano).
const nano = model({
  trunk: 4.31 * GiB, embedding: 1.5 * GiB, tower: 3.11 * GiB, experts: 46.22 * GiB, expertUnit: 3.2 * MiB, expertSpare: 109 * MiB,
  sparse: 8, sparseDraft: 1, stateBytes: 54 * MiB, snapshotBytes: 30 * MiB, layers: 72, embd: 3072, vocab: 262144, expertsUsed: 4, expertFf: 27000, arch: 'mistrallarge5'
})
check('6.29 KiB a token with an fp8 cache, as the engine printed', Math.abs(M.kvBytesPerToken(nano, 'fp8') / 1024 - 6.29) < 0.01)
const its = { ...settings, context: 1048576, kvType: 'fp8', sequences: 1, prefixCacheMB: 4096 }
const box = { cardMB: 16302, cardFreeMB: 15360, ramMB: 64205, ramFreeMB: 55603, pinLimitMB: 51200 }
const onDisk = M.planRadiance(nano, { ...its, tower: 'disk' }, box)
check('tower on disk: the full context fits with a 44 GB pool, as it ran', onDisk.contextMax >= 1048576 && !onDisk.diskMB && onDisk.hostPoolMB === 45056)
for (const from of ['vram', 'ram']) {
  const r = M.recommendRadiance(nano, { ...its, tower: from }, box)
  check(`tower in ${from}: move it to disk, keep the context`, r.tower === 'disk' && r.plan.contextMax >= 1048576 && !r.plan.diskMB)
}
check('with RAM to spare the tower goes to RAM, not disk', M.recommendRadiance(nano, { ...its, tower: 'vram' }, { ...box, ramMB: 131072, ramFreeMB: 120000, pinLimitMB: 100000 }).tower === 'ram')
check('a model that fits keeps its tower where it is', M.recommendRadiance(model({ tower: GiB }), { ...settings, tower: 'vram' }, hw).tower === 'vram')

process.exit(failed ? 1 : 0)
