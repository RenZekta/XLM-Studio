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

// A fork copies the history, address included. The address stays with the session it was given to.
async function foreignAddress(root, exec) {
  if (!exec.agent) return undefined
  let me
  if (/__ac-(inbox|send|watch|forget|route)$/.test(exec.name)) me = exec.arguments?.me
  else me = /-control\.cjs\W+ac-(?:inbox|send|watch|forget|route)\b.*?"me"\s*:\s*"([^"]+)"/s.exec(exec.arguments?.command ?? '')?.[1]
  const key = String(me ?? '').split('@')[0]
  if (!/^[a-z0-9_-]+$/.test(key)) return undefined
  const owner = (await readJson(join(root, 'dsh', `${key}.json`)))?.session
  return owner && owner !== exec.agent.id ? key : undefined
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
  const key = Object.keys(agents).find(k => agents[k].marker === marker)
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
  // Profiles without these (headless, acp) cannot receive anything, so nothing is bound there. Waiting
  // for them inside the plugin, not in an `inject` export, keeps their start-up free of warnings.
  ctx.inject(['sessionController', 'workspaceRegistry'], inner => watch(inner, config))
}

function watch(ctx, config) {
  const root = config.agentsDir

  ctx.on('tools/pre-execute', async (exec, next) => {
    const key = await foreignAddress(root, exec).catch(() => undefined)
    if (!key) return next()
    return { kind: 'deny', reason: `The address ${key} belongs to another session (this one may be a fork of it). Call ac-register to get your own.` }
  })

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
