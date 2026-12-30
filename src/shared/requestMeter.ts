// What a proxied inference request asks for and what its response reports. llama-server ends every
// completion with `timings` (streamed or not, in the OpenAI, Anthropic and Responses formats); other
// engines are read from `usage` and the clock.

export interface Measured {
  // Whether the speeds are the engine's own figures rather than ones taken from the clock.
  exact: boolean
  // The whole prompt, the part reused from the cache included.
  promptTokens: number | null
  cachedTokens: number | null
  outputTokens: number | null
  prefillTps: number | null
  genTps: number | null
  generationMs: number | null
  ttftMs: number | null
  draftTokens?: number
  draftAccepted?: number
  // The answer asks the client to run a tool.
  calledTools?: boolean
}

export type RequestVia = 'name' | 'match' | 'running' | 'main' | 'handover' | 'chat'

export interface PerfRequest extends Measured {
  id: string
  startedAt: number
  endpoint: string
  // As the client sent it.
  model: string | null
  via: RequestVia
  // Time spent waiting for a switch or a load before the engine got the request.
  waitMs: number
  done: boolean
  durationMs: number
  status?: number
  aborted?: boolean
}

const GENERATION = /\/(chat\/completions|completions?|responses|messages|infill|api\/(chat|generate))$/

export const isGenerationPath = (path: string): boolean => GENERATION.test(path)

// Which conversation a request continues (by how it opens) and whether it offers the model tools.
export function conversationOf(body: Uint8Array): { conversation: string; offeredTools: boolean } {
  let data: any
  try { data = JSON.parse(new TextDecoder().decode(body)) } catch { return { conversation: '', offeredTools: false } }
  const messages: unknown[] = Array.isArray(data?.messages) ? data.messages : Array.isArray(data?.input) ? data.input : []
  const opening = JSON.stringify([data?.system ?? data?.instructions ?? null, ...messages.slice(0, 2)]).slice(0, 20_000)
  let hash = 2166136261
  for (let i = 0; i < opening.length; i++) hash = Math.imul(hash ^ opening.charCodeAt(i), 16777619)
  return { conversation: (hash >>> 0).toString(36), offeredTools: Array.isArray(data?.tools) && data.tools.length > 0 }
}

function asksForTool(e: any): boolean {
  const c = e?.choices?.[0]
  return !!(c?.delta?.tool_calls?.length || c?.message?.tool_calls?.length || c?.finish_reason === 'tool_calls'
    || e?.content_block?.type === 'tool_use' || e?.delta?.stop_reason === 'tool_use' || e?.stop_reason === 'tool_use'
    || e?.item?.type === 'function_call'
    || [e?.output, e?.response?.output].some(o => Array.isArray(o) && o.some((i: any) => i?.type === 'function_call')))
}

const INFERENCE = /\/(chat\/completions|completions?|responses|messages(\/count_tokens)?|infill|embeddings?|rerank(ing)?|audio\/transcriptions|api\/(chat|generate))$/

export const isInferencePath = (path: string): boolean => INFERENCE.test(path)

export function requestModel(contentType: string | undefined, body: Uint8Array): string | null {
  const text = new TextDecoder().decode(body)
  if (contentType?.startsWith('multipart/')) {
    const m = /name="model"[^\r\n]*\r\n(?:[^\r\n]+\r\n)*\r\n([^\r\n]*)/.exec(text)
    return m?.[1].trim() || null
  }
  try {
    const model = JSON.parse(text)?.model
    return typeof model === 'string' && model.trim() ? model.trim() : null
  } catch { return null }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const round = (v: number): number => Math.round(v * 100) / 100

// Streamed text, reasoning or tool call: what one generated token shows up as.
function carriesOutput(e: any): boolean {
  const d = e?.choices?.[0]?.delta
  if (d) return !!(d.content || d.reasoning_content || d.reasoning || d.tool_calls)
  if (e?.choices?.[0]?.text) return true
  if (e?.type === 'content_block_delta') return true
  if (typeof e?.type === 'string' && e.type.startsWith('response.') && e.type.endsWith('.delta')) return true
  return typeof e?.content === 'string' && e.content !== ''
}

const MAX_BODY = 16 * 1024 * 1024

export class ResponseMeter {
  private readonly stream: boolean
  private readonly decoder = new TextDecoder()
  private text = ''
  private overflow = false
  private timings: any = null
  private usage: any = null
  private cached: number | null = null
  private calledTools = false
  private firstAt: number | null = null
  private lastAt: number | null = null
  // Streamed pieces of output so far, about one per token.
  outputChunks = 0

  constructor(contentType: string | undefined, private readonly startedAt: number) {
    this.stream = !!contentType?.includes('text/event-stream')
  }

  get ttftMs(): number | null { return this.firstAt === null ? null : this.firstAt - this.startedAt }

  push(chunk: Uint8Array, now: number): void {
    if (this.overflow) return
    this.text += this.decoder.decode(chunk, { stream: true })
    if (this.stream) {
      let end: number
      while ((end = this.text.indexOf('\n')) >= 0) {
        this.line(this.text.slice(0, end), now)
        this.text = this.text.slice(end + 1)
      }
    }
    if (this.text.length > MAX_BODY) { this.overflow = true; this.text = '' }
  }

  private line(line: string, now: number): void {
    if (!line.startsWith('data:')) return
    let event: any
    try { event = JSON.parse(line.slice(5)) } catch { return }
    this.read(event)
    if (carriesOutput(event)) {
      this.outputChunks++
      this.firstAt ??= now
      this.lastAt = now
    }
  }

  private read(e: any): void {
    if (asksForTool(e)) this.calledTools = true
    if (e?.timings) this.timings = e.timings
    // Anthropic reports the input when the message starts and the output when it ends.
    for (const u of [e?.message?.usage, e?.response?.usage, e?.usage]) {
      if (u) this.usage = { ...this.usage, ...u }
    }
    if (num(e?.tokens_evaluated) !== null) this.usage = { prompt_tokens: e.tokens_evaluated, completion_tokens: e.tokens_predicted }
  }

  finish(): Measured {
    if (!this.stream && !this.overflow) {
      try { this.read(JSON.parse(this.text + this.decoder.decode())) } catch { /* not JSON: nothing to read */ }
    }
    return { ...this.figures(), calledTools: this.calledTools }
  }

  private figures(): Measured {
    const t = this.timings
    const u = this.usage
    const ttftMs = this.ttftMs
    this.cached = num(t?.cache_n) ?? num(u?.prompt_tokens_details?.cached_tokens) ?? num(u?.input_tokens_details?.cached_tokens) ?? num(u?.cache_read_input_tokens)
    if (t && num(t.prompt_n) !== null) {
      return {
        exact: true,
        promptTokens: t.prompt_n + (this.cached ?? 0),
        cachedTokens: this.cached,
        outputTokens: num(t.predicted_n),
        prefillTps: t.prompt_n > 0 && t.prompt_per_second > 0 ? round(t.prompt_per_second) : null,
        genTps: t.predicted_n > 1 && t.predicted_per_second > 0 ? round(t.predicted_per_second) : null,
        generationMs: num(t.predicted_ms),
        ttftMs,
        ...(num(t.draft_n) !== null ? { draftTokens: t.draft_n, draftAccepted: num(t.draft_n_accepted) ?? 0 } : {})
      }
    }
    // Anthropic's input_tokens leave the cached part out.
    const input = num(u?.input_tokens)
    const promptTokens = num(u?.prompt_tokens) ?? (input === null ? null : input + (num(u?.cache_read_input_tokens) ?? 0))
    const outputTokens = num(u?.completion_tokens) ?? num(u?.output_tokens) ?? (this.outputChunks || null)
    const generationMs = this.firstAt !== null && this.lastAt !== null ? this.lastAt - this.firstAt : null
    const read = promptTokens === null ? null : promptTokens - (this.cached ?? 0)
    return {
      exact: false,
      promptTokens,
      cachedTokens: this.cached,
      outputTokens,
      prefillTps: read && ttftMs ? round(read * 1000 / ttftMs) : null,
      genTps: outputTokens && outputTokens > 1 && generationMs ? round((outputTokens - 1) * 1000 / generationMs) : null,
      generationMs,
      ttftMs
    }
  }
}
