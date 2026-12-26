// A source repository is "owner/repo" on GitHub. An engine card may name one on another host it lists here,
// as "codeberg.org/owner/repo".
const OTHER_HOSTS = ['codeberg.org']

export const REPO_SLUG_RE = /^(?:codeberg\.org\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export function repoHost(slug: string): string {
  const parts = slug.split('/')
  return parts.length === 3 && OTHER_HOSTS.includes(parts[0]) ? parts[0] : 'github.com'
}

// The repository's own name, without owner or host.
export function repoName(slug: string): string {
  return slug.split('/').pop() ?? slug
}

export function repoOwner(slug: string): string {
  const parts = slug.split('/')
  return parts[parts.length - 2] ?? ''
}

export function repoWebUrl(slug: string): string {
  const host = repoHost(slug)
  return host === 'github.com' ? `https://github.com/${slug}` : `https://${slug}`
}
