import type { TrackedBackend } from './types'
import type { EngineCard, ForkCard } from './engineCard'

// Brings the saved tracker entries and the built-in ones together. Built-in
// entries always exist and always carry their current schema overrides (stored
// copies from older versions would otherwise go stale).
//
// A custom entry for the same repo, added by hand before it became built-in, is
// promoted in place and keeps its folder, so installed binaries and pinned
// templates still resolve. When the repo is tracked twice (the custom entry and
// the built-in one), they become one entry with the built-in folder, and the
// other folders are listed as legacyFolders for their contents to be moved in.
export function mergeDefaultTracked(saved: TrackedBackend[], defaults: TrackedBackend[]): TrackedBackend[] {
  const tracked = [...saved]
  for (const def of defaults) {
    const sameRepo = (t: TrackedBackend) => !t.branch && t.repo.toLowerCase() === def.repo.toLowerCase()
    const matches = tracked.filter(t => t.id === def.id || sameRepo(t))
    if (matches.length > 1) {
      const first = tracked.indexOf(matches[0])
      const legacy = new Set<string>()
      for (const m of matches) {
        for (const f of [m.folderName, ...(m.legacyFolders ?? [])]) if (f.toLowerCase() !== def.folderName.toLowerCase()) legacy.add(f)
      }
      for (const m of matches) tracked.splice(tracked.indexOf(m), 1)
      tracked.splice(Math.min(first, tracked.length), 0, { ...def, legacyFolders: [...legacy] })
      continue
    }
    const idx = tracked.findIndex(t => t.id === def.id || sameRepo(t))
    if (idx === -1) { tracked.push(def); continue }
    const existing = tracked[idx]
    tracked[idx] = existing.id === def.id
      ? { ...existing, ...def }
      : { ...def, id: existing.id, folderName: existing.folderName }
  }
  return tracked
}

// Brings the tracker entries that cards define into the saved list. An entry
// made from a card follows the card (name, branch, parameters) and goes away
// with it. A hand-made entry for the same repo and branch is taken over in
// place, keeping its folder so installed builds and pinned Templates still
// resolve. A built-in entry for the same repo and branch is kept as it is and
// takes the parameters of a fork card shipped with the app (`builtinForks`);
// any other card for it is left out.
//
// A fork card defines a llama.cpp fork. An engine card with a `source` defines
// a git-installed engine in the folder the card names; branches and forks of it
// that were added by hand keep their own entries and folders.
export function mergeCardEntries(
  saved: TrackedBackend[],
  cards: { forks: ForkCard[]; engines: EngineCard[]; builtinForks?: ReadonlySet<string> },
  folderFor: (repo: string, taken: Set<string>, branch?: string) => string
): TrackedBackend[] {
  const ids = new Set([...cards.forks.map(f => f.id), ...cards.engines.map(e => e.id)])
  const tracked = saved.filter(t => !t.fromCard || ids.has(t.fromCard))
  const sameAs = (t: TrackedBackend, repo: string, branch?: string) =>
    t.repo.toLowerCase() === repo.toLowerCase() && (t.branch ?? '') === (branch ?? '')

  for (const fork of cards.forks) {
    const repo = fork.source.repo
    const branch = fork.source.branch || undefined
    const own = tracked.findIndex(t => t.fromCard === fork.id)
    const at = own !== -1 ? own : tracked.findIndex(t => !t.isDefault && !t.fromCard && sameAs(t, repo, branch))
    const builtIn = at === -1 ? tracked.findIndex(t => t.isDefault && sameAs(t, repo, branch)) : -1
    if (builtIn !== -1) {
      if (cards.builtinForks?.has(fork.id)) {
        const entry = { ...tracked[builtIn] }
        if (fork.params) entry.extraCommands = fork.params.categories; else delete entry.extraCommands
        if (fork.defaultOptions) entry.defaultOptions = fork.defaultOptions; else delete entry.defaultOptions
        tracked[builtIn] = entry
      }
      continue
    }
    const base = at !== -1 ? tracked[at] : null
    const taken = new Set(tracked.map(t => t.folderName.toLowerCase()))
    const entry: TrackedBackend = {
      ...(base ?? {}),
      id: base?.id ?? `card-${fork.id}`,
      repo,
      name: fork.label,
      folderName: base?.folderName ?? folderFor(repo, taken, branch),
      isDefault: false,
      fromCard: fork.id
    }
    if (branch) entry.branch = branch; else delete entry.branch
    if (fork.params) entry.extraCommands = fork.params.categories; else delete entry.extraCommands
    if (fork.defaultOptions) entry.defaultOptions = fork.defaultOptions; else delete entry.defaultOptions
    if (at !== -1) tracked[at] = entry; else tracked.push(entry)
  }

  for (const card of cards.engines) {
    if (!card.source) continue
    const repo = card.source.repo
    const branch = card.source.branch || undefined
    const own = tracked.findIndex(t => t.fromCard === card.id)
    // An entry added by hand that already names this engine (picked in the Add
    // dialog before the card had a source) is taken over in place. One with no
    // branch follows the default branch, which is the one a card names.
    const handMade = (t: TrackedBackend) =>
      !t.isDefault && !t.fromCard && t.engine === card.id && t.repo.toLowerCase() === repo.toLowerCase() &&
      (!t.branch || t.branch === branch)
    const at = own !== -1 ? own : tracked.findIndex(handMade)
    const base = at !== -1 ? tracked[at] : null
    const keepFolder = !!base && (base.fromCard === card.id || base.engine === card.id)
    const taken = new Set(tracked.filter((_, i) => i !== at).map(t => t.folderName.toLowerCase()))
    const folder = keepFolder ? base!.folderName : card.engine.folder
    const entry: TrackedBackend = {
      id: base?.id ?? `card-${card.id}`,
      repo,
      name: card.label,
      folderName: taken.has(folder.toLowerCase()) ? folderFor(repo, taken, branch) : folder,
      isDefault: false,
      engine: card.id,
      kind: 'git',
      fromCard: card.id
    }
    if (branch) entry.branch = branch
    if (at !== -1) tracked[at] = entry; else tracked.push(entry)
  }
  return tracked
}
