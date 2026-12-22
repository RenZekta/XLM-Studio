// Whether a chat template has reasoning-preserve logic to turn on at all. A template that keeps the
// reasoning of earlier turns reads `reasoning_content` off past assistant messages; one that only
// produces or strips a <think> block for the current turn never mentions it. Looking for that word in
// the template source is a cheap and reliable stand-in for parsing the Jinja.
export function templateSupportsReasoningPreserve(template: string | null | undefined): boolean {
  if (!template) return false
  return /reasoning_content/i.test(template)
}
