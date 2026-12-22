// The part of the Template's free-text flags that needs nothing else: reading the text into flag entries and the
// words appended to a launch command. customArgs.ts has the editor's side; the engines' launchers use this one.

// Template-level free text holding flags the parameter schema does not list.
// The key starts with `__`, so every launch path already skips it as an
// internal key; the words in it are appended to the command separately.
export const CUSTOM_ARGS_KEY = '__customArgs'

// Flags the Template sets from its own fields (model file, port). Typing them
// here would fight those fields, so they are left out of the launch command.
export const RESERVED_FLAGS = new Set(['-m', '--model', '--port'])

export interface CustomArgEntry {
  flag: string
  // Words after the flag, quotes removed. Empty for a switch.
  values: string[]
  // Character range of the whole entry in the source text, end exclusive.
  start: number
  end: number
  // Position of the flag word itself, for highlighting.
  flagStart: number
  flagEnd: number
}

const unquote = (v: string) => v.replace(/^(["'])(.*)\1$/, '$2')

// A flag is a dash and a letter. A bare number such as -1 is a value.
const isFlagWord = (w: string) => /^--?[A-Za-z]/.test(w)

// Splits free text into flag entries. A flag takes every word up to the next
// flag, so multi-value flags (--lora-scaled FILE SCALE) stay in one entry.
// `--flag=value` is read as two words and line continuations are dropped.
export function parseCustomArgs(text: string): CustomArgEntry[] {
  const entries: CustomArgEntry[] = []
  const re = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g
  let current: CustomArgEntry | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    let word = m[0]
    const wordStart = m.index
    if (word === '\\' || word === '^') continue
    let inlineValue: string | undefined
    if (word.startsWith('--')) {
      const eq = word.indexOf('=')
      if (eq > 2) { inlineValue = word.slice(eq + 1); word = word.slice(0, eq) }
    }
    if (isFlagWord(word)) {
      current = { flag: word, values: [], start: wordStart, end: wordStart + word.length, flagStart: wordStart, flagEnd: wordStart + word.length }
      if (inlineValue !== undefined) { current.values.push(unquote(inlineValue)); current.end = wordStart + m[0].length }
      entries.push(current)
    } else if (current) {
      current.values.push(unquote(word))
      current.end = wordStart + word.length
    } else {
      // Words before the first flag are passed on as typed.
      current = { flag: '', values: [unquote(word)], start: wordStart, end: wordStart + word.length, flagStart: wordStart, flagEnd: wordStart }
      entries.push(current)
    }
  }
  return entries
}

// The words appended to the launch command: every typed flag except the
// reserved ones (the ones the engine's launcher writes itself). Flags the controls also manage pass through too;
// being last on the command line, the typed value is the one the engine keeps.
export function customArgsLaunchTokens(text: unknown, reserved: ReadonlySet<string> = RESERVED_FLAGS): string[] {
  if (typeof text !== 'string' || !text.trim()) return []
  const out: string[] = []
  for (const e of parseCustomArgs(text)) {
    if (reserved.has(e.flag)) continue
    if (e.flag) out.push(e.flag)
    out.push(...e.values)
  }
  return out
}

