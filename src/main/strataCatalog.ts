import type { StrataTable } from '../shared/strata'

// The families and variants an installed Strata engine offers, read from its
// own clone so a new family or a fork's models need no app update:
//   - the file table (data/gguf_fingerprints.json): "family/variant" keys, the
//     authoritative pairing for every file the engine installs;
//   - setup.py: the families it declares that the table does not list (the
//     own-path ones, like Qwen3.6, carry their variants in a "models" dict;
//     the model-specific ones (Hy4, Inkling, Ling, Qwen4) name their key and
//     variants through the strata_control modules, which `readModule` hands
//     over as text).
// Python is not run; setup.py is read as text, and anything that does not
// parse leaves just what the table gave.

// The text of strata_control/<name>.py, or null when there is none.
export type ModuleReader = (name: string) => string | null

export interface StrataCatalog {
  // Family -> its variants, in the order the engine lists them.
  families: Record<string, string[]>
}

interface DictEntry { key: string; value: string }

// The text of one string literal starting at `i` (past the quote), and the
// index after it. Handles ', " and triple quotes, and backslash escapes.
function skipString(src: string, i: number): number {
  const q = src[i]
  const triple = src.startsWith(q.repeat(3), i)
  const end = triple ? q.repeat(3) : q
  let j = i + (triple ? 3 : 1)
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue }
    if (src.startsWith(end, j)) return j + end.length
    if (!triple && src[j] === '\n') return j
    j++
  }
  return src.length
}

// The entries of the dict literal whose '{' is at `open`: each top-level
// string key with the source text of its value. Entries that are not
// `"key": value` (a ** spread) are skipped. With `identifiers`, a key that is
// a dotted name (`hy4_family.FAMILY`) is kept too, as that name.
function dictEntries(src: string, open: number, identifiers = false): DictEntry[] {
  const entries: DictEntry[] = []
  let i = open + 1
  const skipSpace = () => {
    while (i < src.length) {
      if (/\s/.test(src[i])) i++
      else if (src[i] === '#') { while (i < src.length && src[i] !== '\n') i++ }
      else break
    }
  }
  while (i < src.length) {
    skipSpace()
    if (src[i] === '}' || i >= src.length) break
    if (src[i] === ',') { i++; continue }
    let key: string | null = null
    if (src[i] === '"' || src[i] === "'") {
      const end = skipString(src, i)
      key = src.slice(i + 1, end - 1)
      i = end
      skipSpace()
    } else if (identifiers) {
      const id = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/.exec(src.slice(i))
      if (id) { key = id[0]; i += id[0].length; skipSpace() }
    }
    // The value (or an entry we do not understand) runs to the next comma at
    // depth 0 or the closing brace.
    let depth = 0
    const from = i
    while (i < src.length) {
      const c = src[i]
      if (c === '"' || c === "'") { i = skipString(src, i); continue }
      if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue }
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
      else if (c === ',' && depth === 0) break
      i++
    }
    if (key !== null && src[from] === ':') entries.push({ key, value: src.slice(from + 1, i) })
  }
  return entries
}

// The entries of a module-level `NAME = { ... }`.
function topLevelDict(src: string, name: string, identifiers = false): DictEntry[] {
  const m = new RegExp(`^${name}\\s*=\\s*\\{`, 'm').exec(src)
  return m ? dictEntries(src, m.index + m[0].length - 1, identifiers) : []
}

// The string a module-level `NAME = "text"` holds, for a `module.NAME` reference.
function constOf(read: ModuleReader | undefined, ref: string): string | null {
  const m = /^(\w+)\.(\w+)$/.exec(ref.trim())
  const text = m && read ? read(m[1]) : null
  return text && m ? new RegExp(`^${m[2]}\\s*=\\s*"([^"]*)"`, 'm').exec(text)?.[1] ?? null : null
}

// The quoted names of a module-level `NAME = ( ... )` tuple or list, with a
// `*OTHER` spread replaced by that tuple's names. Comments are skipped.
function tupleNames(module: string, name: string, depth = 0): string[] {
  const m = new RegExp(`^${name}\\s*=\\s*[(\\[]`, 'm').exec(module)
  if (!m || depth > 4) return []
  const from = m.index + m[0].length
  let i = from
  let level = 1
  while (i < module.length && level > 0) {
    const c = module[i]
    if (c === '"' || c === "'") { i = skipString(module, i); continue }
    if (c === '#') { while (i < module.length && module[i] !== '\n') i++; continue }
    if (c === '(' || c === '[') level++
    else if (c === ')' || c === ']') level--
    i++
  }
  const out: string[] = []
  for (const t of module.slice(from, i - 1).matchAll(/#[^\n]*|["']([^"']+)["']|\*\s*(\w+)|\b([A-Za-z_]\w*)\b/g)) {
    if (t[1]) out.push(t[1])
    else if (t[2]) out.push(...tupleNames(module, t[2], depth + 1))
    else if (t[3]) {
      // A bare name stands for the string a module-level `NAME = "text"` holds.
      const value = new RegExp(`^${t[3]}\\s*=\\s*"([^"]*)"`, 'm').exec(module)?.[1]
      if (value) out.push(value)
    }
  }
  return out
}

// The model-specific tables (HY4_FAMILIES, QWEN4_FAMILIES, ...): `module.FAMILY: {...
// "models": {**{b: {...} for b in module.ORDER[::-1]}, **{b: {...} for b in other.ORDER}} ...}`.
// The family is the key's constant, the variants the order tuples the comprehensions walk
// (reversed with [::-1]). Every top-level `<NAME>_FAMILIES` dict that is not one of the
// plain tables read above has this shape, so a family added to setup.py needs no change here.
const PLAIN_FAMILY_DICTS = new Set(['FAMILIES', 'OWN_PATH_FAMILIES', 'PREVIEW_FAMILIES', 'MULTI_FILE_FAMILIES'])

function shapeDicts(setupPy: string): string[] {
  const out: string[] = []
  for (const m of setupPy.matchAll(/^([A-Z][A-Z0-9_]*_FAMILIES)\s*=\s*\{/gm)) {
    if (!PLAIN_FAMILY_DICTS.has(m[1]) && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

// The index of the brace closing the one at `open`.
function closingBrace(src: string, open: number): number {
  let depth = 0
  let i = open
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'") { i = skipString(src, i); continue }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
    i++
  }
  return src.length
}

function shapeFamily(entry: DictEntry, read: ModuleReader | undefined): { family: string; models: string[] } | null {
  const family = /^\w+\.\w+$/.test(entry.key) ? constOf(read, entry.key) : entry.key
  if (!family) return null
  const open = /"models"\s*:\s*\{/.exec(entry.value)
  if (!open) return { family, models: [] }
  const start = open.index + open[0].length - 1
  const body = entry.value.slice(start, closingBrace(entry.value, start) + 1)
  const walks = [...body.matchAll(/\bfor\s+\w+\s+in\s+(\w+)\.(\w+)(\[::-1\])?/g)]
  if (walks.length === 0) return { family, models: modelsOf(entry.value, read) }
  const models: string[] = []
  for (const walk of walks) {
    const text = read ? read(walk[1]) : null
    const list = text ? tupleNames(text, walk[2]) : []
    for (const name of walk[3] ? list.reverse() : list) if (!models.includes(name)) models.push(name)
  }
  return { family, models }
}

// The entries of the dict a `"models": {` key opens inside a value.
function modelsOf(value: string, read?: ModuleReader): string[] {
  const m = /"models"\s*:\s*\{/.exec(value)
  if (!m) return []
  const out: string[] = []
  for (const e of dictEntries(value, m.index + m[0].length - 1, true)) {
    const name = /^\w+\.\w+$/.test(e.key) ? constOf(read, e.key) : e.key
    if (name) out.push(name)
  }
  return out
}

// The quoted names in a tuple's text.
const names = (tuple: string): string[] => [...tuple.matchAll(/["']([^"']+)["']/g)].map(m => m[1])

export function parseStrataCatalog(setupPy: string | null, table: StrataTable | null, readModule?: ModuleReader): StrataCatalog {
  const families: Record<string, string[]> = {}
  const add = (family: string, model?: string) => {
    const list = (families[family] ??= [])
    if (model && !list.includes(model)) list.push(model)
  }
  const fromTable = new Set<string>()
  for (const key of Object.keys(table ?? {})) {
    if (key.startsWith('_')) continue
    const [family, model] = key.split('/')
    if (family && model) { add(family, model); fromTable.add(family) }
  }
  if (setupPy) {
    try {
      const models = topLevelDict(setupPy, 'MODELS')
      const defaults = /\.get\("families",\s*\(([^)]*)\)\)/.exec(setupPy)?.[1] ?? ''
      for (const f of topLevelDict(setupPy, 'FAMILIES')) {
        if (fromTable.has(f.key)) continue
        // A variant names the families it is for; one that does not is for
        // the families setup.py defaults to.
        add(f.key)
        for (const m of models) {
          const only = /"families"\s*:\s*\(([^)]*)\)/.exec(m.value)
          if (names(only ? only[1] : defaults).includes(f.key)) add(f.key, m.key)
        }
      }
      for (const f of topLevelDict(setupPy, 'OWN_PATH_FAMILIES')) {
        if (fromTable.has(f.key)) continue
        add(f.key)
        for (const m of modelsOf(f.value)) add(f.key, m)
      }
      for (const dict of shapeDicts(setupPy)) {
        for (const e of topLevelDict(setupPy, dict, true)) {
          const f = shapeFamily(e, readModule)
          if (!f || fromTable.has(f.family)) continue
          add(f.family)
          for (const m of f.models) add(f.family, m)
        }
      }
    } catch {
      // Keep what the table gave.
    }
  }
  return { families }
}

// Each family's "tag", the prefix of its models' run config names. Families without one are left out.
export function parseFamilyTags(setupPy: string | null, readModule?: ModuleReader): Record<string, string> {
  const tags: Record<string, string> = {}
  if (!setupPy) return tags
  try {
    for (const dict of ['FAMILIES', 'OWN_PATH_FAMILIES', 'MULTI_FILE_FAMILIES']) {
      for (const f of topLevelDict(setupPy, dict)) {
        const m = /"tag"\s*:\s*"([^"]*)"/.exec(f.value)
        if (m) tags[f.key] = m[1]
      }
    }
    for (const dict of shapeDicts(setupPy)) {
      for (const e of topLevelDict(setupPy, dict, true)) {
        const family = shapeFamily(e, readModule)?.family
        const ref = /"tag"\s*:\s*(?:"([^"]*)"|([\w.]+))/.exec(e.value)
        const tag = ref?.[1] ?? (ref?.[2] ? constOf(readModule, ref[2]) : null)
        if (family && tag) tags[family] = tag
      }
    }
  } catch {
    // Tags read so far are kept.
  }
  return tags
}
