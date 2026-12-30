// XLM Studio's DSH bridge. XLM Studio writes a copy next to its agent state and adds it to the DSH
// profiles it manages, so changes belong in src/main/agents/dshBridge.raw.mjs. No dependencies.
// The session is bound while its ac-register call returns, and mail XLM Studio releases for it (after
// the model queue and `wait`) is steered into that session, mid-turn included.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const name = 'xlm-studio-bridge'

const MARKER = /xlm-ac-[0-9a-f]{16}/

const readJson = async (path) => {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return undefined }
}

const freeze = (value) => {
  if (value && typeof value === 'object') Object.values(value).forEach(freeze)
  return Object.freeze(value)
}

// The MCP tool, or the control script run from a shell. Other output that happens to hold a marker,
// such as a printed agents.json, must not bind anything.
const isRegister = (exec) =>
  /__ac-register$/.test(exec.name) || /-control\.cjs\W+ac-register\b/.test(JSON.stringify(exec.arguments ?? ''))

// The addresses a call acts as, for the tools that act as one. undefined stands for one that could
// not be read out of a shell command.
function actingAs(exec) {
  if (/__ac-(inbox|send|watch|forget|route)$/.test(exec.name)) return [exec.arguments?.me]
  const command = exec.arguments?.command ?? ''
  if (!/-control\.cjs\W+ac-(?:inbox|send|watch|forget|route)\b/.test(command)) return []
  const found = [...command.matchAll(/\\?"me\\?"\s*:\s*\\?"([^"\\]*)/g)].map(m => m[1])
  return found.length ? found : [undefined]
}

// A session uses its own addresses only, so a fork (which copies the history, address included) or
// any other session is refused. With `strict`, so is an address nobody is known to own.
async function refusedAddress(root, exec, strict) {
  const asked = exec.agent ? actingAs(exec) : []
  if (!asked.length) return undefined
  const agents = await readJson(join(root, 'agents.json')) ?? {}
  const aliases = await readJson(join(root, 'aliases.json')) ?? {}
  for (const me of asked) {
    const named = String(me ?? '').split('@')[0]
    const key = Object.hasOwn(aliases, named) ? aliases[named] : named
    const owner = /^[a-z0-9_-]+$/.test(key)
      ? (await readJson(join(root, 'dsh', `${key}.json`)))?.session ?? agents[key]?.session
      : undefined
    if (owner === exec.agent.id || (!owner && !strict)) continue
    return named || 'named by this command'
  }
  return undefined
}

async function bind(root, key, session) {
  const dir = join(root, 'dsh')
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `${key}.tmp`)
  await writeFile(tmp, JSON.stringify({ session }), { mode: 0o600 })
  await rename(tmp, join(dir, `${key}.json`))
}

async function bindFromResult(root, exec, result) {
  if (!exec.agent || result.isError || !isRegister(exec)) return
  const marker = MARKER.exec((result.content ?? []).map(c => c.text ?? '').join('\n'))?.[0]
  if (!marker) return
  const agents = await readJson(join(root, 'agents.json')) ?? {}
  // Only the session XLM Studio registered it for: naming another session in the call returns that
  // session's address and marker, which must not move it here.
  const key = Object.keys(agents).find(k => agents[k].marker === marker && agents[k].session === exec.agent.id)
  if (key) await bind(root, key, exec.agent.id)
}

async function drain(ctx, root) {
  const bound = join(root, 'dsh')
  for (const file of await readdir(bound).catch(() => [])) {
    if (!file.endsWith('.json')) continue
    const dir = join(bound, file.slice(0, -5))
    const names = (await readdir(dir).catch(() => [])).filter(n => n.endsWith('.md')).sort()
    if (!names.length) continue
    const session = (await readJson(join(bound, file)))?.session
    if (!session || ctx.workspaceRegistry.archivedSessionIds.includes(session)) continue
    const found = await ctx.sessionController.resolveAgent(session)
    if ('error' in found) continue // gone, or not this host's: the mail stays
    for (const mail of names) {
      const path = join(dir, mail)
      const claimed = path + '.taken'
      // Renaming first means two hosts never deliver one message twice.
      try { await rename(path, claimed) } catch { continue }
      try {
        found.agent.steer(freeze({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: await readFile(claimed, 'utf8') }],
          source: { kind: 'ac-mail', producer: 'xlm-bridge' },
        }))
      } catch {
        await rename(claimed, path)
        break
      }
      await rm(claimed, { force: true })
    }
  }
}

// Pairs made by the older @local/xlm-bridge package, so those sessions keep their mail.
async function adopt(root, home) {
  const old = await readJson(join(home, 'xlm-bridge.json'))
  const agents = await readJson(join(root, 'agents.json')) ?? {}
  for (const pair of old?.pairs ?? []) {
    if (agents[pair.key] && !await readJson(join(root, 'dsh', `${pair.key}.json`))) await bind(root, pair.key, pair.session)
  }
}

export function apply(ctx, config) {
  if (!config?.agentsDir) return
  // Profiles without these (headless, acp) cannot receive anything, so nothing is bound there and only
  // other sessions' addresses are refused. Waiting for the services inside the plugin, not in an
  // `inject` export, keeps their start-up free of warnings.
  let strict = false
  ctx.on('tools/pre-execute', async (exec, next) => {
    // A check that fails refuses.
    const refused = await refusedAddress(config.agentsDir, exec, strict).catch(() => 'you gave')
    if (refused === undefined) return next()
    return { kind: 'deny', reason: `The address ${refused} does not belong to this session (a fork does not inherit one). Call ac-register to get your own.` }
  })
  ctx.inject(['sessionController', 'workspaceRegistry'], inner => {
    strict = true
    watch(inner, config)
  })
}

function watch(ctx, config) {
  const root = config.agentsDir

  // The session id goes with the call, so registering again returns the same address.
  ctx.on('tools/execute', (exec, next) => {
    if (exec.agent && /__ac-register$/.test(exec.name)) exec.arguments = freeze({ ...exec.arguments, session: exec.agent.id })
    return next()
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    await bindFromResult(root, exec, result).catch(() => {})
    return next()
  })

  // XLM Studio releases nothing, and loads no model, while this stamp is old.
  let beat = 0
  const alive = async () => {
    if (Date.now() - beat < 10_000) return
    beat = Date.now()
    await mkdir(join(root, 'dsh'), { recursive: true })
    await writeFile(join(root, 'dsh', 'alive'), '')
  }

  let running = false
  const tick = () => {
    if (running) return
    running = true
    alive().then(() => drain(ctx, root)).catch(() => {}).finally(() => { running = false })
  }
  ctx.effect(() => {
    if (config.dshHome) adopt(root, config.dshHome).catch(() => {})
    tick()
    const timer = setInterval(tick, config.intervalMs ?? 2000)
    timer.unref?.()
    return () => clearInterval(timer)
  })
}
