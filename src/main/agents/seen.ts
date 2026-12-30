// Which GitHub activity is already in an agent's context. A post the agent made itself shows there as
// the URL or commit its tool printed, under the person's own account, so the author cannot tell.

const URL = /github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull|commit)\/([0-9a-f]+)(#[\w-]+)?/gi
// What git prints for a commit it made or pushed.
const COMMITTED = /\[[\w./-]+ (?:\(root-commit\) )?([0-9a-f]{7,40})\]|\b[0-9a-f]{7,40}\.\.\.?([0-9a-f]{7,40})\b/g

export function githubRefs(text: string): string[] {
  const refs = new Set<string>()
  for (const [, repo, kind, id, part] of text.matchAll(URL)) {
    refs.add(kind === 'commit' ? `commit:${id.toLowerCase()}` : `${repo}/${kind}/${id}${part ?? ''}`.toLowerCase())
  }
  for (const [, made, pushed] of text.matchAll(COMMITTED)) refs.add(`commit:${made ?? pushed}`)
  return [...refs]
}

export function hasSeen(seen: ReadonlySet<string>, url: string): boolean {
  const [ref] = githubRefs(url)
  if (!ref) return false
  if (!ref.startsWith('commit:')) return seen.has(ref)
  return [...seen].some(s => s.startsWith('commit:') && s.length >= 14 && ref.startsWith(s))
}

// The link of a subscription event, as it stands in the message and in its quoted delivery.
export const eventUrl = (text: string): string | null => /^(?:> )?(https:\/\/github\.com\/\S+)$/m.exec(text)?.[1] ?? null
