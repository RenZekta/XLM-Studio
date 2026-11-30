import type { Template } from '../../../shared/types'
function cleanName(filename: string): string {
  return filename
    .replace(/\.gguf$/i, '')
    .replace(/\.ggml$/i, '')
    .replace(/\.strata$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b(Q\d[_KMS]*|IQ\d[_KMS]*|F16|F32|BF16|GGUF|GGML)\b/gi, '') 
    .replace(/\s+/g, ' ')
    .trim()
}
function detectQuant(filename: string): string {
  const u = filename.toUpperCase()
  if (/IQ1|Q1/.test(u)) return 'q1'
  if (/IQ2|Q2/.test(u)) return 'q2'
  if (/Q3/.test(u)) return 'q3'
  if (/Q4/.test(u)) return 'q4'
  if (/Q5/.test(u)) return 'q5'
  if (/Q6/.test(u)) return 'q6'
  if (/Q8/.test(u)) return 'q8'
  if (/F16|BF16/.test(u)) return 'f16'
  if (/F32/.test(u)) return 'f32'
  return 'q4' 
}
function detectSize(filename: string): string {
  const m = filename.match(/(\d+(\.\d+)?)\s*[Bb]/i)
  if (!m) return 'unknown'
  const b = parseFloat(m[1])
  if (b >= 65) return '70b'
  if (b >= 30) return '34b'
  if (b >= 20) return '24b'
  if (b >= 12) return '13b'
  if (b >= 7) return '7b'
  if (b >= 3) return '3b'
  if (b >= 1) return '1b'
  return 'unknown'
}
function detectFamily(filename: string): string {
  const u = filename.toLowerCase()
  if (u.includes('llama')) return 'Llama'
  if (u.includes('mistral') || u.includes('mixtral')) return 'Mistral'
  if (u.includes('phi')) return 'Phi'
  if (u.includes('gemma')) return 'Gemma'
  if (u.includes('qwen')) return 'Qwen'
  if (u.includes('deepseek')) return 'DeepSeek'
  if (u.includes('falcon')) return 'Falcon'
  if (u.includes('vicuna')) return 'Vicuna'
  if (u.includes('wizard')) return 'WizardLM'
  if (u.includes('dolphin')) return 'Dolphin'
  if (u.includes('openhermes') || u.includes('hermes')) return 'Hermes'
  if (u.includes('orca')) return 'Orca'
  if (u.includes('stablelm')) return 'StableLM'
  return 'LLM'
}
interface RecommendedSettings {
  ctxSize: number
  threads: number
  batchSize: number
  gpuLayers: number
  temp: number
  repeatPenalty: number
  description: string
}
function getRecommendedSettings(filename: string): RecommendedSettings {
  const quant = detectQuant(filename)
  const size = detectSize(filename)
  const family = detectFamily(filename)
  // Don't set a hardcoded ctx-size. Let llama-server use the model's
  // native context length (ctx=0 = from model). The web UI will show the real
  // value from the server's /props endpoint.
  const ctxSize = 0
  const threadMap: Record<string, number> = {
    '1b': 2, '3b': 4, '7b': 4, '13b': 6, '24b': 6, '34b': 8, '70b': 8, unknown: 4
  }
  const threads = threadMap[size] ?? 4
  const batchMap: Record<string, number> = {
    '1b': 256, '3b': 256, '7b': 512, '13b': 512, '24b': 512, '34b': 1024, '70b': 1024, unknown: 512
  }
  const batchSize = batchMap[size] ?? 512
  const quantLabel = quant.toUpperCase()
  const sizeLabel = size === 'unknown' ? '' : ` ${size.toUpperCase()}`
  return {
    ctxSize,
    threads,
    batchSize,
    gpuLayers: 0,
    temp: 0.7,
    repeatPenalty: 1.1,
    description: `${family}${sizeLabel} ${quantLabel} — ctx ${ctxSize.toLocaleString()}, ${threads} threads (auto-configured)`
  }
}
export function getNextPort(existingTemplates: Template[]): number {
  const usedPorts = new Set(existingTemplates.map(t => t.serverPort))
  let port = 8080
  while (usedPorts.has(port)) port++
  return port
}
export function buildDefaultTemplate(
  filename: string,
  modelPath: string,
  existingTemplates: Template[] = [],
  backendName = '',
  backendKey = ''
): Template {
  const settings = getRecommendedSettings(filename)
  const port = getNextPort(existingTemplates)
  const args: Record<string, string | number | boolean | null> = {
    '--threads': settings.threads,
    '--gpu-layers': settings.gpuLayers,   // was --n-gpu-layers (mismatched commands.json)
    '--batch-size': settings.batchSize,
    '--temp': settings.temp,
    '--repeat-penalty': settings.repeatPenalty
  }
  // Context size: when not set explicitly, the run-model handler injects
  // --ctx-size 0 (use the model's native context length from the GGUF file).
  // We intentionally do NOT add --ctx-size here so the server picks up the
  // native context. (See ipc.ts run-model for the safety-net injection.)
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName(filename) || filename,
    description: settings.description,
    modelPath,
    serverPort: port,
    backendVersion: backendName,
    backendKey,
    args,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
}
