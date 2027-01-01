// Turns a launch's `--flag value` words into the YAML of an engine that reads its settings from a file
// (launch.configFile). The layout is Radiance's: `server:` and `models: { NAME: { ... } }`.

export interface ConfigFileSpec {
  serverKeys?: string[]
  defaults?: Record<string, string>
}

// A plain scalar only where YAML reads it back as the same number or boolean; JSON objects and lists are YAML's flow
// style already; everything else is double-quoted, which JSON escaping satisfies.
function scalar(value: string): string {
  if (/^(true|false|-?\d+(\.\d+)?)$/.test(value)) return value
  if (/^[[{]/.test(value)) {
    try { return JSON.stringify(JSON.parse(value)) } catch { /* quoted below */ }
  }
  return JSON.stringify(value)
}

export function configModelName(name: string): string {
  return name.replace(/\.(rad|gguf)$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'default'
}

export function configFileYaml(words: string[], modelName: string, spec: ConfigFileSpec): { yaml: string } | { error: string } {
  const values = new Map<string, string[]>()
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (!/^--[A-Za-z0-9_-]+(=|$)/.test(word)) return { error: `"${word}" cannot be written to the engine's settings file. Custom Arguments take "--name value".` }
    const eq = word.indexOf('=')
    const key = word.slice(2, eq > 0 ? eq : undefined)
    let value = 'true'
    if (eq > 0) value = word.slice(eq + 1)
    else if (i + 1 < words.length && !words[i + 1].startsWith('--')) value = words[++i]
    values.set(key, [...(values.get(key) ?? []), value])
  }
  for (const [key, value] of Object.entries(spec.defaults ?? {})) if (!values.has(key)) values.set(key, [value])
  const server = new Set(spec.serverKeys ?? [])
  // These repeat into a list; of any other flag given twice the last one counts, as on a command line.
  const lists = new Set(['lora', 'allow-host', 'trusted-proxy', 'keep-token'])
  const render = (keys: Array<[string, string[]]>, indent: string) => keys.map(([k, v]) =>
    `${indent}${k}: ${lists.has(k) ? `[${v.map(x => JSON.stringify(x)).join(', ')}]` : scalar(v[v.length - 1])}`)
  const all = [...values]
  const yaml = [
    'server:', ...render(all.filter(([k]) => server.has(k)), '  '),
    'models:', `  ${JSON.stringify(modelName)}:`, ...render(all.filter(([k]) => !server.has(k)), '    ')
  ]
  return { yaml: yaml.join('\n') + '\n' }
}
