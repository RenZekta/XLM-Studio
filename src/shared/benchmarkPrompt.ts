// What the benchmark sends. The default is three short prompts; a Template can also be
// tested with prompts of a given size, made here, to see how prompt processing speed holds
// up as the input grows.

export const DEFAULT_BENCHMARK_PROMPTS: readonly string[] = [
  'Hi',
  'Describe the most beautiful scenery you can imagine',
  'Create an svg painting that matches your description'
]

export const BENCHMARK_PROMPT_COUNT_MAX = 10
export const BENCHMARK_PROMPT_TOKENS_MAX = 1_000_000

// The instruction that ends a generated prompt, so the model answers briefly and the run
// measures reading the input, not writing a long reply.
const FOOTER = '\n\nSummarize the text above in one short sentence.'
const FOOTER_TOKENS = 12

// Plain English words that are one token each in common tokenizers.
const WORDS = (
  'the of and to in is you that it he was for on are as with his they at be this from have or by one had not but what all were when we there can an ' +
  'your which their said if do will each about how up out them then she many some so these would other into has more her two like him see time could no make ' +
  'than first been its who now people my made over did down only way find use may water long little very after words called just where most know get through ' +
  'back much before go good new write our me man too any day same right look think also around another came come work three word must because does part even ' +
  'place well such here take why help put different away again off went old number great tell men say small every found still between name should home big ' +
  'give air line set own under read last never us left end along while might next sound below saw something thought both few those always looked show large ' +
  'often together asked house don world going want school important until form food keep children feet land side without boy once animal life enough took ' +
  'sometimes four head above kind began almost live page got earth need far hand high year mother light country father let night picture being study second ' +
  'soon story since white ever paper hard near sentence better best across during today however sure knew try told young sun thing whole hear example heard ' +
  'several change answer room sea against top turned learn point city play toward five using himself usually money seen car morning'
).split(' ')

// A small deterministic generator: the same seed always gives the same text.
function rng(seed: number): () => number {
  let a = (seed * 2654435761 + 0x9e3779b9) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Sentences of random common words, at least `chars` long, cut at a sentence end.
export function fillerText(chars: number, seed: number): string {
  const next = rng(seed)
  const out: string[] = []
  let length = 0
  while (length < chars) {
    const n = 7 + Math.floor(next() * 9)
    const words: string[] = []
    for (let i = 0; i < n; i++) words.push(WORDS[Math.floor(next() * WORDS.length)])
    words[0] = words[0][0].toUpperCase() + words[0].slice(1)
    const sentence = `${words.join(' ')}.`
    out.push(sentence)
    length += sentence.length + 1
  }
  return out.join(' ')
}

// About 4 characters per token for English text.
export const CHARS_PER_TOKEN = 4

// A prompt of about `tokens` tokens. `seed` makes prompts differ, so one run cannot reuse
// another's cache.
export function buildBenchmarkPrompt(tokens: number, seed = 0, charsPerToken = CHARS_PER_TOKEN): string {
  const body = Math.max(1, Math.floor(tokens) - FOOTER_TOKENS)
  return `${fillerText(Math.round(body * charsPerToken), seed)}${FOOTER}`
}

// After a real count of the tokens in a prompt, the characters per token it implies.
export function refineCharsPerToken(prompt: string, measuredTokens: number): number {
  return measuredTokens > 0 ? prompt.length / measuredTokens : CHARS_PER_TOKEN
}

// What is stored in the history for a generated prompt, instead of thousands of words.
export function describeGeneratedPrompt(tokens: number, index: number): string {
  return `[generated prompt ${index + 1}, about ${tokens} tokens]`
}

export function clampPromptTokens(n: unknown): number | null {
  const v = typeof n === 'string' ? Number(n) : n
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) return null
  return Math.min(BENCHMARK_PROMPT_TOKENS_MAX, Math.floor(v))
}
