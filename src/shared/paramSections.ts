import type { CommandCategory, CommandParam, NativeSectionDef } from './types'

// Sections of an app-drawn editor's parameter list, from the layout of its engine's card (sections and
// hidden). Kept free of React so the grouping can be checked against the real schema
// (scripts/params-sections-verify.js).

export interface ParamSection { key: string; title: string; icon: string; rows: CommandParam[] }

// With a search query a row has to match it; otherwise Common shows the curated flags and Full all of them.
export function buildParamSections(
  categories: CommandCategory[],
  opts: { query: string; full: boolean; common: ReadonlySet<string>; sections?: NativeSectionDef[]; hidden?: readonly string[] }
): ParamSection[] {
  const hidden = new Set(opts.hidden ?? [])
  const defs: NativeSectionDef[] = opts.sections ?? categories.map(c => ({ key: c.name, iconFrom: c.name, from: [{ category: c.name }] }))
  const q = opts.query.trim().toLowerCase()
  const visible = (cmd: CommandParam): boolean => {
    if (hidden.has(cmd.arg)) return false
    if (q) return cmd.label.toLowerCase().includes(q) || cmd.arg.toLowerCase().includes(q) || !!(cmd.short && cmd.short.toLowerCase().includes(q))
    return opts.full || opts.common.has(cmd.arg)
  }
  const rowsOf = (cat: CommandCategory, only?: string[], skip?: string[]): CommandParam[] =>
    cat.commands.filter(c => (!only || only.includes(c.arg)) && !(skip && skip.includes(c.arg)) && visible(c))
  const out: ParamSection[] = defs.map(def => {
    const rows = def.from.flatMap(f => {
      const cat = categories.find(c => c.name === f.category)
      return cat ? rowsOf(cat, f.only, f.skip) : []
    })
    const lead = def.lead ?? []
    const ordered = [...lead.map(a => rows.find(r => r.arg === a)).filter((r): r is CommandParam => !!r), ...rows.filter(r => !lead.includes(r.arg))]
    return { key: def.key, title: def.key, icon: categories.find(c => c.name === def.iconFrom)?.icon ?? '', rows: ordered }
  })
  // A category the table does not know (a fork's own) follows the known sections.
  const used = new Set(defs.flatMap(d => d.from.map(f => f.category)))
  for (const cat of categories) {
    if (!used.has(cat.name)) out.push({ key: cat.name, title: cat.name, icon: cat.icon, rows: rowsOf(cat) })
  }
  return out
}
