// Basalt's (and Caldera's) /metrics read as the four counters the Performance view charts
// from (llama.cpp's names: prompt and predicted tokens, and the seconds they took).
//
// Basalt counts all four itself and moves each pair together, so no state is kept between
// polls. The one difference is the prompt: its prompt_tokens_total counts every token of
// every prompt, the ones read from the prefix cache too, while prompt_seconds_total is the
// time spent reading the tokens that were not cached. Charting the sum over the seconds
// would show a cache hit as a huge speed, so the cached tokens are taken off, which leaves
// what llama.cpp's own prompt_tokens_total counts: the tokens processed.

export function basaltToLlamaMetrics(m: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  const prompt = m['basalt_prompt_tokens_total']
  if (typeof prompt === 'number') out['llamacpp:prompt_tokens_total'] = Math.max(0, prompt - (m['basalt_prefix_cache_hit_tokens_total'] ?? 0))
  if (typeof m['basalt_prompt_seconds_total'] === 'number') out['llamacpp:prompt_seconds_total'] = m['basalt_prompt_seconds_total']
  if (typeof m['basalt_generation_tokens_total'] === 'number') out['llamacpp:tokens_predicted_total'] = m['basalt_generation_tokens_total']
  if (typeof m['basalt_decode_seconds_total'] === 'number') out['llamacpp:tokens_predicted_seconds_total'] = m['basalt_decode_seconds_total']
  return out
}
