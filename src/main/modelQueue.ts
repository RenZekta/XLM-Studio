import type { RouteVia } from '../shared/reverseProxy'

// One queue for every request through the reverse proxy, taken in the order received. A request for a
// loaded model goes straight through. Loads happen one at a time: a model loads beside the others when it
// fits in memory, and otherwise the ones in its way are stopped once they have answered.
//
// A model that has just answered is left a few seconds before it is stopped: the answer may be the call
// that sends `wait`.
//
// A model that is in use keeps its turn: it is not stopped for another until no request has come for it
// for the queue timeout, so an agent is not cut off while its tools run. An agent whose answer calls no
// tool has finished, and gives the turn up sooner.
//
// A model the queue loaded is stopped once it has been idle for the set time.
//
// `wait` stalls all loading, for a job that needs the machine (an engine test). Explicit starts (the UI,
// MCP) are not held by it. When it ends, the model that was in use before goes first.

export type Tier = 'vram' | 'ram'
export interface QueueModel { id: string; name: string; port: number; ready: boolean; byQueue: boolean }

export interface QueueDeps {
  // Every running model, the longest running first.
  running: () => QueueModel[]
  // A start on this port that something else has under way.
  starting: (port: number) => Promise<unknown> | undefined
  start: (id: string) => Promise<{ success: boolean; error?: string }>
  stop: (id: string) => Promise<unknown>
  ready: (id: string) => Promise<void>
  // Whether the model can load beside what is running, and which memory is short when it cannot.
  fits: (id: string) => Promise<{ ok: true } | { ok: false; short: Tier }>
  uses: (id: string, tier: Tier) => boolean
  soleRun: () => Promise<boolean>
  // How long a model in use keeps its turn after a request; 0 for not at all.
  queueTimeoutMs?: () => Promise<number>
  // How long a model the queue loaded may sit unused; 0 for ever.
  idleLimitMs?: () => Promise<number>
  describe: (id: string) => { name: string; port: number } | null
  log: (templateId: string | null, message: string, warn: boolean) => void
}

export type Resolution = { target: string; via: RouteVia; warning?: string } | { status: number; error: string }

export interface View {
  // The model plain requests on the port go to, or the one about to.
  primary: string | null
  isRunning: (id: string) => boolean
  waiting: boolean
}

export interface Grant { id: string; via: RouteVia; release: () => void }
// How a generation ended: whether its request offered tools and whether the answer called one.
export interface Answer { conversation: string; offeredTools: boolean; calledTools: boolean; aborted: boolean }
export type Acquired = Grant | { status: number; error: string } | null

export interface QueueStatus {
  waiting: { until: number; template: string | null; soleRun: boolean } | null
  queued: number
  loading: string | null
  // The model whose turn the queued requests are waiting for.
  blockedBy: string | null
}

const PRIORITY_FIRST_MS = 120_000
const PRIORITY_IDLE_MS = 30_000
const PRIORITY_MAX_MS = 10 * 60_000
const SETTLE_MS = 5000
const FINISHED_MS = 30_000
export const QUEUE_TIMING = { first: PRIORITY_FIRST_MS, idle: PRIORITY_IDLE_MS, max: PRIORITY_MAX_MS, settle: SETTLE_MS, finished: FINISHED_MS, idleCheck: 30_000 }
export const WAIT_DEFAULT_MINUTES = 180
const WAIT_MAX_MINUTES = 24 * 60

interface Ticket {
  seq: number
  port: number
  resolve: (view: View) => Resolution
  done: (result: Acquired) => void
  // Loads a model back after a wait; no response hangs on it.
  restore?: boolean
  // Wakes an agent, which is new work: held by a wait even when its model is loaded.
  wake?: boolean
  // Set while this ticket's load runs, so a generic name keeps the target it was given.
  pinned?: { target: string; via: RouteVia; warning?: string }
}

export function createModelQueue(deps: QueueDeps, timing: Omit<typeof QUEUE_TIMING, 'idleCheck' | 'finished'> & { idleCheck?: number; finished?: number } = QUEUE_TIMING) {
  let pending: Ticket[] = []
  let seq = 0
  const active = new Map<string, number>()
  const lastUsed = new Map<string, number>()
  const drained = new Map<string, (() => void)[]>()
  // Models about to be stopped: new requests for them queue behind the load that needs the room.
  const reserved = new Set<string>()
  let job: { target: string | null; port: number } | null = null
  // A sole-run trim asked for while a load was under way.
  let trimLater: { keep: string | null } | null = null
  // The queued load cannot go ahead until something changes.
  let stalled = false
  let pauses = 0
  let lastServed: string | null = null
  let wait: { until: number; template: string | null; soleRun: boolean; timer: NodeJS.Timeout } | null = null
  let priority: { id: string; expires: number; cap: number; timer: NodeJS.Timeout | null } | null = null
  // Per model: conversations waiting on a tool, the last request that offered none, the last final answer.
  const turns = new Map<string, { working: Map<string, number>; other: number; done: number }>()
  let timeoutMs = 0
  let blockedBy: string | null = null
  let retry: NodeJS.Timeout | null = null
  let pumping = false
  let again = false
  let closed = false

  const find = (id: string) => deps.running().find(m => m.id === id)
  const nameOf = (id: string) => deps.describe(id)?.name ?? id

  function hold(id: string): () => void {
    active.set(id, (active.get(id) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (active.get(id) ?? 1) - 1
      if (left > 0) active.set(id, left)
      else {
        active.delete(id)
        drained.get(id)?.forEach(f => f())
        drained.delete(id)
      }
      lastUsed.set(id, Date.now())
      lastServed = id
      if (priority?.id === id) priority.expires = Math.min(priority.cap, Date.now() + timing.idle)
      stalled = false
      pump()
    }
  }

  const drain = (id: string): Promise<void> => !active.get(id) ? Promise.resolve()
    : new Promise(r => drained.set(id, [...(drained.get(id) ?? []), r]))

  const isProtected = (id: string) => priority?.id === id

  function heldUntil(id: string): number {
    const t = turns.get(id)
    if (!t || !timeoutMs) return 0
    const asked = Math.max(t.other, ...t.working.values())
    return Math.max(asked && asked + timeoutMs, t.done && t.done + Math.min(timeoutMs, timing.finished ?? FINISHED_MS))
  }
  const holdsTurn = (id: string) => timeoutMs > 0 && (!!active.get(id) || heldUntil(id) > Date.now())

  function note(id: string, a: Answer): void {
    const t = turns.get(id) ?? { working: new Map<string, number>(), other: 0, done: 0 }
    turns.set(id, t)
    const now = Date.now()
    if (a.aborted || a.offeredTools && !a.calledTools) {
      t.working.delete(a.conversation)
      // Side requests of a finished agent, a title or a summary, do not extend its turn.
      t.other = 0
      t.done = now
    } else if (a.offeredTools) t.working.set(a.conversation, now)
    else if (t.working.size || now - t.done >= (timing.finished ?? FINISHED_MS)) t.other = now
  }

  // Looks again when the model in the way may have given up its turn.
  function lookAgainAt(time: number): void {
    if (retry) clearTimeout(retry)
    retry = setTimeout(() => { stalled = false; pump() }, Math.max(50, time - Date.now()))
    retry.unref?.()
  }

  function endPriority(): void {
    if (priority?.timer) clearTimeout(priority.timer)
    priority = null
    stalled = false
  }

  function watchPriority(): void {
    if (!priority) return
    if (priority.timer) clearTimeout(priority.timer)
    const left = priority.expires - Date.now()
    priority.timer = setTimeout(() => {
      if (!priority) return
      const busy = !!active.get(priority.id) && Date.now() < priority.cap
      if (busy || Date.now() < priority.expires) return watchPriority()
      endPriority()
      pump()
    }, Math.max(left, 200))
    priority.timer.unref?.()
  }

  // False when, by the time the model had answered, the stop was no longer wanted.
  async function evict(id: string, why: string, wanted: () => boolean = () => true, settle = 0): Promise<boolean> {
    reserved.add(id)
    for (;;) {
      await drain(id)
      const left = (lastUsed.get(id) ?? 0) + settle - Date.now()
      if (left <= 0 || !wanted()) break
      await new Promise(r => setTimeout(r, left))
    }
    if (!wanted()) {
      reserved.delete(id)
      return false
    }
    if (find(id)) {
      deps.log(id, `Reverse proxy: stopping "${nameOf(id)}" ${why}`, false)
      await deps.stop(id)
    }
    return true
  }

  // What may be stopped to make room, the cheapest to lose first: models the queue loaded, then ones the
  // person started on the same port. Their other ports are left alone.
  const victims = (target: string, port: number) => deps.running()
    .filter(m => m.id !== target && (m.byQueue || m.port === port))
    .sort((a, b) => Number(b.byQueue) - Number(a.byQueue) || (lastUsed.get(a.id) ?? 0) - (lastUsed.get(b.id) ?? 0))

  // Whether a queued load should still go ahead.
  const stillWanted = (target: string) => !wait && pauses === 0 &&
    pending.some(t => { const r = t.pinned ?? t.resolve(view(t)); return 'target' in r && r.target === target })

  // Makes room for the target. 'blocked' when that would take the model that has priority, 'dropped' when
  // the load stopped being wanted.
  async function makeRoom(target: string, port: number): Promise<'ok' | 'blocked' | 'dropped'> {
    if (find(target)) return 'ok'
    const wanted = () => stillWanted(target)
    timeoutMs = await deps.queueTimeoutMs?.() ?? 0
    // A busy model is never picked, so its own requests keep going through while others wait.
    const blocked = (inTheWay: QueueModel[]): 'blocked' => {
      const holder = inTheWay.find(m => holdsTurn(m.id))
      if (holder) {
        blockedBy = holder.id
        const until = Math.min(...inTheWay.map(m => heldUntil(m.id)).filter(t => t > Date.now()))
        if (Number.isFinite(until)) lookAgainAt(until)
      }
      return 'blocked'
    }
    if (wait?.soleRun || await deps.soleRun()) {
      const others = deps.running().filter(m => m.id !== target)
      if (others.some(m => isProtected(m.id) || holdsTurn(m.id))) return blocked(others)
      for (const m of others) if (!await evict(m.id, `(sole run) to load "${nameOf(target)}"`, wanted, timing.settle)) return 'dropped'
      return 'ok'
    }
    for (;;) {
      const fit = await deps.fits(target)
      if (fit.ok) return 'ok'
      const inTheWay = victims(target, port).filter(m => deps.uses(m.id, fit.short))
      const next = inTheWay.find(m => !isProtected(m.id) && !holdsTurn(m.id))
      // Nothing left to stop: the engine does what it can with the memory there is.
      if (!next) return inTheWay.length === 0 ? 'ok' : blocked(inTheWay)
      if (!await evict(next.id, `to make room for "${nameOf(target)}"`, wanted, timing.settle)) return 'dropped'
    }
  }

  function failAll(target: string, error: string): void {
    for (const t of [...pending]) {
      const r = t.pinned ?? t.resolve(view(t))
      if ('target' in r && r.target === target) finish(t, { status: 503, error })
    }
  }

  async function load(ticket: Ticket, route: { target: string; warning?: string }): Promise<void> {
    const { target } = route
    job = { target, port: ticket.port }
    blockedBy = null
    try {
      const room = await makeRoom(target, ticket.port)
      if (room !== 'ok' || !find(target) && !stillWanted(target)) {
        stalled = room === 'blocked'
        ticket.pinned = undefined
        return
      }
      if (!find(target)) {
        deps.log(target, `Reverse proxy: loading "${nameOf(target)}"`, false)
        const started = await deps.start(target)
        if (!started.success && !find(target)) {
          deps.log(target, `Reverse proxy: "${nameOf(target)}" did not start: ${started.error}`, true)
          return failAll(target, `"${nameOf(target)}" did not start: ${started.error}`)
        }
        if (route.warning) deps.log(target, route.warning, true)
      }
      await deps.ready(target)
      lastUsed.set(target, Date.now())
    } catch (err) {
      deps.log(target, `Reverse proxy: ${(err as Error).message}`, true)
      failAll(target, (err as Error).message)
    } finally {
      finishJob()
    }
  }

  function finishJob(): void {
    for (const id of turns.keys()) if (!find(id)) turns.delete(id)
    reserved.clear()
    job = null
    const trimming = trimLater
    trimLater = null
    if (trimming) void trim(trimming.keep)
    pump()
  }

  function view(t: Ticket): View {
    const here = deps.running().find(m => m.port === t.port && !reserved.has(m.id))
    return {
      primary: here?.id ?? (job?.port === t.port ? job.target : null),
      isRunning: id => !!find(id) && !reserved.has(id),
      waiting: !!wait
    }
  }

  function finish(t: Ticket, result: Acquired): void {
    const at = pending.indexOf(t)
    if (at < 0) return
    pending.splice(at, 1)
    t.done(result)
  }

  function grant(t: Ticket, route: { target: string; via: RouteVia }): void {
    const release = hold(route.target)
    deps.ready(route.target).then(
      () => finish(t, { id: route.target, via: route.via, release }),
      err => { release(); finish(t, { status: 503, error: (err as Error).message }) }
    )
  }

  const granted = new WeakSet<Ticket>()

  function step(): void {
    const ranked = pending.filter(t => !granted.has(t)).map(t => ({ t, r: t.pinned ?? t.resolve(view(t)) }))
    const rank = (x: typeof ranked[number]) => x.t.restore ? 0 : priority && 'target' in x.r && x.r.target === priority.id ? 1 : 2
    ranked.sort((a, b) => rank(a) - rank(b) || a.t.seq - b.t.seq)
    for (const { t } of ranked) {
      // Resolved again: a load started earlier in this pass changes what a generic name means.
      const r = t.pinned ?? t.resolve(view(t))
      if ('error' in r) { finish(t, r); continue }
      if (find(r.target) && !reserved.has(r.target)) {
        // During a wait only a request that names a loaded model is served.
        if (wait && (t.wake || r.via === 'running' || r.via === 'main')) continue
        granted.add(t)
        grant(t, r)
        continue
      }
      if (job || wait || pauses > 0 || stalled || reserved.has(r.target)) continue
      const starting = deps.starting(t.port)
      if (starting) { void starting.then(() => pump(), () => pump()); continue }
      t.pinned = r
      void load(t, r)
    }
  }

  function pump(): void {
    if (closed) return
    if (pumping) { again = true; return }
    pumping = true
    try {
      do { again = false; step() } while (again)
    } finally { pumping = false }
  }

  function acquire(port: number, resolve: Ticket['resolve'], onGone: (cancel: () => void) => void, wake?: boolean): Promise<Acquired> {
    return new Promise(done => {
      const ticket: Ticket = {
        seq: ++seq, port, resolve, wake,
        done: result => {
          // A request that left while it waited gives its place up.
          if (gone && result && 'release' in result) result.release()
          done(gone ? null : result)
        }
      }
      let gone = false
      onGone(() => {
        gone = true
        if (!granted.has(ticket)) finish(ticket, null)
        pump()
      })
      pending.push(ticket)
      stalled = false
      pump()
    })
  }

  async function unloadIdle(): Promise<void> {
    const limit = await deps.idleLimitMs?.()
    if (!limit || job || wait || pauses > 0 || closed) return
    const idle = (id: string) => !active.get(id) && !isProtected(id) &&
      !pending.some(t => { const r = t.pinned ?? t.resolve(view(t)); return 'target' in r && r.target === id })
    for (const m of deps.running()) {
      if (job || !m.byQueue || !idle(m.id)) continue
      const since = lastUsed.get(m.id)
      if (since === undefined) lastUsed.set(m.id, Date.now())
      else if (Date.now() - since >= limit) {
        job = { target: null, port: -1 }
        try { await evict(m.id, `after ${Math.round(limit / 60_000)} min idle`, () => !active.get(m.id)) }
        finally { finishJob() }
      }
    }
  }
  const idleTimer = setInterval(() => void unloadIdle().catch(err => deps.log(null, `Reverse proxy: ${(err as Error).message}`, false)), timing.idleCheck ?? QUEUE_TIMING.idleCheck)
  idleTimer.unref?.()

  // Stops every running model but `keep`, each once it has answered.
  async function trim(keep: string | null): Promise<void> {
    if (job) {
      trimLater = { keep }
      return
    }
    const others = deps.running().filter(m => m.id !== keep)
    if (others.length === 0) return
    job = { target: null, port: -1 }
    try {
      for (const m of others) await evict(m.id, '(sole run)')
    } finally {
      finishJob()
    }
  }

  function startWait(o: { minutes?: number; template?: string | null; soleRun?: boolean } = {}): void {
    const minutes = Math.min(WAIT_MAX_MINUTES, Math.max(1, o.minutes || WAIT_DEFAULT_MINUTES))
    const template = o.template ?? wait?.template ?? lastServed ?? deps.running()[0]?.id ?? null
    if (wait) clearTimeout(wait.timer)
    endPriority()
    const timer = setTimeout(() => releaseWait({ restore: true, expired: true }), minutes * 60_000)
    timer.unref?.()
    wait = { until: Date.now() + minutes * 60_000, template, soleRun: !!o.soleRun, timer }
    deps.log(null, `Queue paused (wait) for up to ${minutes} min${template ? `; "${nameOf(template)}" goes first afterwards` : ''}${o.soleRun ? '; sole run' : ''}.`, false)
    if (o.soleRun) void trim(template)
  }

  function releaseWait(o: { restore?: boolean; expired?: boolean } = {}): boolean {
    if (!wait) return false
    clearTimeout(wait.timer)
    const { template } = wait
    wait = null
    stalled = false
    // What ran during the wait was the waiting job's own; nobody's turn carries over.
    turns.clear()
    deps.log(null, o.expired ? 'Queue resumed: the wait ran out.' : 'Queue resumed: the wait was released.', !!o.expired)
    const info = template ? deps.describe(template) : null
    if (template && info) {
      priority = { id: template, expires: Date.now() + timing.first, cap: Date.now() + timing.max, timer: null }
      watchPriority()
      if (o.restore !== false && !find(template)) {
        pending.push({
          seq: ++seq, port: info.port, restore: true,
          resolve: () => ({ target: template, via: 'name' }),
          done: result => { if (result && 'release' in result) result.release() }
        })
      }
    }
    pump()
    return true
  }

  return {
    acquire,
    hold,
    note,
    pump,
    // Lets the queued requests go without waiting out the current model's turn.
    skipTurn(): void {
      turns.clear()
      stalled = false
      pump()
    },
    trim: (keep?: string | null) => trim(keep === undefined ? lastServed : keep),
    startWait,
    releaseWait,
    // Stalls loading without a wait's priority rules, while XLM Studio itself starts and stops models.
    pause(): () => void {
      pauses++
      let done = false
      return () => {
        if (done) return
        done = true
        pauses--
        pump()
      }
    },
    // Stops the queue's own models on a port that is being started on explicitly.
    async vacate(port: number | null): Promise<void> {
      const mine = deps.running().filter(m => (port === null || m.port === port) && m.byQueue)
      for (const m of mine) await evict(m.id, 'for a model started by hand')
      mine.forEach(m => reserved.delete(m.id))
      if (mine.length) pump()
    },
    // A model exited or was started outside the queue.
    changed(): void {
      stalled = false
      pump()
    },
    get waiting(): boolean { return !!wait },
    get lastServed(): string | null { return lastServed },
    status(): QueueStatus {
      return {
        waiting: wait ? { until: wait.until, template: wait.template ? nameOf(wait.template) : null, soleRun: wait.soleRun } : null,
        queued: pending.filter(t => !t.restore && !granted.has(t)).length,
        loading: job?.target ? nameOf(job.target) : null,
        blockedBy: stalled && blockedBy && find(blockedBy) && pending.some(t => !granted.has(t)) ? nameOf(blockedBy) : null
      }
    },
    close(): void {
      closed = true
      clearInterval(idleTimer)
      if (retry) clearTimeout(retry)
      if (wait) clearTimeout(wait.timer)
      endPriority()
      for (const t of [...pending]) finish(t, { status: 503, error: 'XLM Studio is quitting' })
    }
  }
}

export type ModelQueue = ReturnType<typeof createModelQueue>
