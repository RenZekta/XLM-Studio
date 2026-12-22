// Verifies how a Template whose model is missing finds the same-named model among the detected
// ones, and the folder label the Template's model menu shows.
//
//   node scripts/model-reconnect-verify.js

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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model-reconnect-'))
function load(entry, name) {
  const out = path.join(tmp, name + '.js')
  esbuild.buildSync({ entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', outfile: out, logLevel: 'error' })
  return require(out)
}
const R = load('src/shared/modelReconnect.ts', 'reconnect')
const S = load('src/shared/modelSource.ts', 'source')

const entry = (p, shards) => ({ name: p.split('/').pop(), path: p, size: 1, ...(shards ? { shards } : {}) })
const group = (folderPath, rootPath, models, extra = {}) => ({ folder: folderPath.split('/').pop(), folderPath, rootPath, external: rootPath !== '/app/models', models, mmproj: null, mmprojs: [], specDecodeSidecars: [], totalSize: 1, modelSize: 1, ...extra })

const qwenA = entry('/app/models/Qwen/Qwen3-8B-Q4_K_M.gguf')
const qwenB = entry('/mnt/ssd/llm/Qwen/Qwen3-8B-Q4_K_M.gguf')
const gemma = entry('/mnt/ssd/llm/Gemma/gemma-3-12b.gguf')
const shard1 = entry('/mnt/ssd/llm/Big/big-00001-of-00002.gguf')
const shard2 = entry('/mnt/ssd/llm/Big/big-00002-of-00002.gguf')
const big = { name: 'big.gguf', path: shard1.path, size: 2, shards: { present: 2, total: 2, files: [shard1, shard2] } }
const groups = [
  group('/app/models/Qwen', '/app/models', [qwenA]),
  group('/mnt/ssd/llm/Qwen', '/mnt/ssd/llm', [qwenB]),
  group('/mnt/ssd/llm/Gemma', '/mnt/ssd/llm', [gemma], { mmproj: { name: 'mmproj-F16.gguf', path: '/mnt/ssd/llm/Gemma/mmproj-F16.gguf', size: 1 }, mmprojs: [{ name: 'mmproj-F16.gguf', path: '/mnt/ssd/llm/Gemma/mmproj-F16.gguf', size: 1 }] }),
  group('/mnt/ssd/llm/Big', '/mnt/ssd/llm', [big])
]

const find = p => R.findSameNamedModel(p, groups)
check('a missing file is found by its name in another folder', find('/old/place/gemma-3-12b.gguf')?.path === gemma.path)
check('the name match ignores case', find('/old/GEMMA-3-12B.GGUF')?.path === gemma.path)
check('a Windows path is read by its last segment', find('D:\\models\\Gemma\\gemma-3-12b.gguf')?.path === gemma.path)
check('two folders holding the name are a conflict: none is picked, both are listed in order', find('/old/Qwen/Qwen3-8B-Q4_K_M.gguf') === null && R.findSameNamedModels('/old/Qwen/Qwen3-8B-Q4_K_M.gguf', groups).map(h => h.path).join() === [qwenA.path, qwenB.path].join())
check('a name with one match is not a conflict', R.findSameNamedModels('/old/gemma-3-12b.gguf', groups).length === 1)
check('the same file listed twice is one match', R.findSameNamedModels('/old/gemma-3-12b.gguf', [groups[2], groups[2]]).length === 1)
check('a different name finds nothing', find('/old/other-model.gguf') === null)
check('a shard is matched by its own name inside a set', find('/old/big-00002-of-00002.gguf')?.path === shard2.path && find('/old/big-00001-of-00002.gguf')?.path === shard1.path)
check('the group of the match comes back', find('/old/gemma-3-12b.gguf').group.folder === 'Gemma')
check('its projector is found by name in that group', R.findSameNamedMmproj('/old/Gemma/mmproj-F16.gguf', groups[2]) === '/mnt/ssd/llm/Gemma/mmproj-F16.gguf' && R.findSameNamedMmproj('/old/mmproj-BF16.gguf', groups[2]) === null)

// labels
const label = g => S.modelGroupLabel(g, groups)
check('a model folder is named with the models folder it was found in', label(groups[2]) === 'Gemma (llm) [has mmproj]' && label(groups[0]) === 'Qwen (models)')
check('(external) is gone', !groups.some(g => /external/.test(label(g))))
check('a model directly in a models folder shows no folder twice', S.modelGroupLabel(group('/mnt/ssd/llm', '/mnt/ssd/llm', [gemma]), groups) === 'llm')
const clash = [group('/d/models/A', '/d/models', [qwenA]), group('/e/models/B', '/e/models', [qwenB])]
check('two models folders with the same name are told apart by their parent', S.modelRootLabel(clash[0], clash) === 'd/models' && S.modelRootLabel(clash[1], clash) === 'e/models')
check('a group without a root shows just its folder', S.modelGroupLabel({ ...groups[0], rootPath: undefined }, groups) === 'Qwen')
check('Windows roots are read by their segments', S.modelRootLabel(group('D:\\LLM\\Qwen', 'D:\\LLM', [qwenA]), groups) === 'LLM')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
