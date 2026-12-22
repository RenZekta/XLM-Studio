import type { BackendVersion } from './types'
import { compareBackendVersions, isComparableBackendVersion } from './backendVersion'

// Several installs of the same engine version, and what each is called.
//
// Installs are grouped by engine, repo, backend type and version. Copies that are
// identical collapse into one listed entry. When different ones remain (a modified
// clone, a hand-made copy beside the app's own), the app's own unmodified one keeps
// the plain version and the rest are numbered `-custom`, `-custom-1`, ... Versions older
// than the Engine Tracker's latest get an `old-` prefix in what is shown.

// What is known about an install in a group of more than one.
export interface VariantFacts {
  // `git status --porcelain` printed something (a clone only).
  dirty: boolean
  // Identical content gives an identical fingerprint.
  fingerprint: string
}

export interface DuplicateGroup {
  label: string
  kept: string
  // Paths of the copies that are not listed because they match `kept` exactly.
  hidden: string[]
}

// What the Engine Tracker says is newest for a repo: a release tag, a commit, or both.
export interface LatestInfo {
  tag?: string | null
  commit?: string | null
}

export function variantGroupKey(b: Pick<BackendVersion, 'engine' | 'backendKey' | 'backendType' | 'version'>): string {
  return [b.engine ?? 'llama.cpp', b.backendKey, b.backendType ?? '', b.version].join('\u0000')
}

export function variantGroups(builds: BackendVersion[]): BackendVersion[][] {
  const groups = new Map<string, BackendVersion[]>()
  for (const b of builds) {
    const key = variantGroupKey(b)
    const list = groups.get(key)
    if (list) list.push(b)
    else groups.set(key, [b])
  }
  return [...groups.values()]
}

// null when the tracker has not said what is newest.
export function isLatestInstall(b: Pick<BackendVersion, 'version' | 'commit'>, latest: LatestInfo | null | undefined): boolean | null {
  const tag = latest?.tag?.trim() || null
  const commit = latest?.commit?.trim().toLowerCase() || null
  if (!tag && !commit) return null
  const mine = b.commit?.trim().toLowerCase() || null
  if (commit && mine && (commit.startsWith(mine) || mine.startsWith(commit))) return true
  if (tag) {
    if (b.version.trim().toLowerCase() === tag.toLowerCase()) return true
    if (isComparableBackendVersion(b.version) && isComparableBackendVersion(tag)) return compareBackendVersions(b.version, tag) >= 0
  }
  return false
}

function customSuffix(index: number, total: number): string {
  return total === 1 ? '-custom' : `-custom-${index + 1}`
}

// A name shown for an install: its version label inside the parentheses of the
// display name the scan produced.
function labelled(displayName: string, version: string, label: string): string {
  const tail = `(${version})`
  return displayName.endsWith(tail) ? `${displayName.slice(0, -tail.length)}(${label})` : displayName
}

// Collapses identical installs, labels the rest. `facts` is needed only for the
// builds of a group with more than one member (by `id`); a build without facts is
// treated as unmodified and unique.
export function resolveVariants(
  builds: BackendVersion[],
  facts: ReadonlyMap<string, VariantFacts>,
  latestOf: (b: BackendVersion) => LatestInfo | null | undefined
): { builds: BackendVersion[]; duplicates: DuplicateGroup[] } {
  const listed: BackendVersion[] = []
  const duplicates: DuplicateGroup[] = []
  const decorate = (b: BackendVersion, suffix: string): BackendVersion => {
    const current = isLatestInstall(b, latestOf(b))
    const old = current === false
    const label = `${old ? 'old-' : ''}${b.version}${suffix}`
    const out: BackendVersion = { ...b, versionLabel: label, old }
    if (suffix) out.name = `${b.name}${suffix}`
    if (label !== b.version) out.displayName = labelled(b.displayName, b.version, label)
    return out
  }
  const order = new Map(builds.map((b, i) => [b.id, i]))
  for (const group of variantGroups(builds)) {
    if (group.length === 1) { listed.push(decorate(group[0], '')); continue }
    // The app's own installs come first, so they are the ones kept and the reference.
    const sorted = [...group].sort((a, b) => Number(!!b.tracked) - Number(!!a.tracked) || order.get(a.id)! - order.get(b.id)!)
    const distinct: BackendVersion[] = []
    const seen = new Map<string, BackendVersion>()
    const hiddenOf = new Map<string, string[]>()
    for (const b of sorted) {
      const fp = facts.get(b.id)?.fingerprint ?? `unknown:${b.id}`
      const first = seen.get(fp)
      if (first) hiddenOf.set(first.id, [...(hiddenOf.get(first.id) ?? []), b.path])
      else { seen.set(fp, b); distinct.push(b) }
    }
    for (const [keptId, hidden] of hiddenOf) {
      const kept = distinct.find(b => b.id === keptId)!
      duplicates.push({ label: `${kept.backendKey} ${kept.version}`, kept: kept.path, hidden })
    }
    if (distinct.length === 1) { listed.push(decorate(distinct[0], '')); continue }
    const plain = distinct.find(b => !facts.get(b.id)?.dirty)
    const custom = distinct.filter(b => b !== plain)
    if (plain) listed.push(decorate(plain, ''))
    custom.forEach((b, i) => listed.push(decorate(b, customSuffix(i, custom.length))))
  }
  const index = new Map(builds.map((b, i) => [b.id, i]))
  listed.sort((a, b) => (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0))
  return { builds: listed, duplicates }
}

// The distinct version labels of the builds of one repo, newest first.
export function versionsOfRepo(builds: BackendVersion[]): string[] {
  const seen = new Map<string, BackendVersion>()
  for (const b of builds) {
    const label = b.versionLabel ?? b.version
    if (!seen.has(label)) seen.set(label, b)
  }
  return [...seen.keys()]
}
