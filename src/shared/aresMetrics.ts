// Ares's /metrics read as the four counters the Performance view charts from
// (llama.cpp's names: prompt and predicted tokens, and the seconds they took).
//
// Ares counts tokens live but gives time only as histograms, and it feeds all five of
// them together, once, when a request ends with a reply. Read poll by poll, tokens and
// seconds would change in different polls and the points would be lost. So a window
// is closed only when a request has finished and none is running: then the tokens of
// the window and the seconds of the finished requests belong together, and the
// four counters made here move together, once per window.
//
//   prompt seconds  = the time from leaving the line to the first token
//   decode seconds  = the time from the first token to the end
//   decode tokens   = the tokens after each request's first
//
// A window with a cancelled request is dropped: its tokens are counted, its time is not.

export type AresRaw = Record<string, number>

export interface AresSyncState {
  requests: number
  promptObserved: number
  cancelled: number
  promptTokens: number
  // generated tokens without each request's first
  decodeTokens: number
  promptSum: number
  decodeSum: number
  // False until a poll found the server idle: only then are the counters and the
  // histograms known to describe the same requests.
  synced: boolean
  // The counters handed to the monitor.
  out: { promptTokens: number; promptSeconds: number; predTokens: number; predSeconds: number }
}

const KEYS = [
  'ares_prompt_tokens_total', 'ares_generated_tokens_total', 'ares_sequences',
  'ares_request_seconds_count', 'ares_request_seconds_sum',
  'ares_time_to_first_token_seconds_count', 'ares_time_to_first_token_seconds_sum',
  'ares_request_prompt_seconds_count', 'ares_request_prompt_seconds_sum'
] as const

function outOf(s: AresSyncState | null): Record<string, number> {
  const o = s?.out ?? { promptTokens: 0, promptSeconds: 0, predTokens: 0, predSeconds: 0 }
  return {
    'llamacpp:prompt_tokens_total': o.promptTokens,
    'llamacpp:prompt_seconds_total': o.promptSeconds,
    'llamacpp:tokens_predicted_total': o.predTokens,
    'llamacpp:tokens_predicted_seconds_total': o.predSeconds
  }
}

function read(raw: AresRaw): Omit<AresSyncState, 'out' | 'synced'> & { sequences: number } {
  return {
    requests: raw['ares_request_seconds_count'],
    promptObserved: raw['ares_request_prompt_seconds_count'],
    cancelled: raw['ares_requests_cancelled_total'] ?? 0,
    promptTokens: raw['ares_prompt_tokens_total'],
    decodeTokens: Math.max(0, raw['ares_generated_tokens_total'] - raw['ares_time_to_first_token_seconds_count']),
    promptSum: raw['ares_request_prompt_seconds_sum'],
    decodeSum: Math.max(0, raw['ares_request_seconds_sum'] - raw['ares_time_to_first_token_seconds_sum']),
    sequences: raw['ares_sequences']
  }
}

// `prev` is null at the first poll. A model that is not loaded answers with
// ares_model_loaded alone: nothing has changed then, and that is not a fault.
export function syncAresMetrics(raw: AresRaw, prev: AresSyncState | null): { metrics: Record<string, number>; state: AresSyncState | null } {
  if (!KEYS.every(k => typeof raw[k] === 'number')) return { metrics: outOf(prev), state: prev }
  const now = read(raw)
  const zero = { promptTokens: 0, promptSeconds: 0, predTokens: 0, predSeconds: 0 }
  const base = (out: AresSyncState['out'], synced: boolean): AresSyncState => ({
    requests: now.requests, promptObserved: now.promptObserved, cancelled: now.cancelled, promptTokens: now.promptTokens,
    decodeTokens: now.decodeTokens, promptSum: now.promptSum, decodeSum: now.decodeSum, synced, out
  })
  const idle = now.sequences === 0
  // The first poll sets the baseline, and so does a model that was loaded again (its counters start over);
  // with a request running they wait, because that request's tokens are counted and its time is not yet.
  const restarted = !!prev && prev.synced && (now.requests < prev.requests || now.promptTokens < prev.promptTokens)
  if (!prev || restarted || !prev.synced) {
    if (prev && !restarted && !idle) return { metrics: outOf(prev), state: prev }
    return { metrics: outOf(prev), state: base(prev?.out ?? zero, idle) }
  }
  // Something still runs: the window stays open.
  if (!idle) return { metrics: outOf(prev), state: prev }
  const finished = now.requests - prev.requests
  const out = { ...prev.out }
  // A cancelled request has tokens in the counters and no time in the histograms.
  if (finished > 0 && now.cancelled === prev.cancelled) {
    out.predTokens += Math.max(0, now.decodeTokens - prev.decodeTokens)
    out.predSeconds += Math.max(0, now.decodeSum - prev.decodeSum)
    // The prompt histograms miss a request whose queue time the engine did not report.
    if (now.promptObserved - prev.promptObserved === finished) {
      out.promptTokens += Math.max(0, now.promptTokens - prev.promptTokens)
      out.promptSeconds += Math.max(0, now.promptSum - prev.promptSum)
    }
  }
  // Idle: whatever the window held has been taken or dropped, so the next one starts here.
  return { metrics: outOf({ ...prev, out }), state: base(out, true) }
}
