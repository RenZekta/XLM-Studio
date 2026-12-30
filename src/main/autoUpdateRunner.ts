// Coalesce update requests without losing one that arrives while a run is active.
export function createAutoUpdateRunner(run: () => Promise<unknown>): () => Promise<unknown> {
  let active: Promise<unknown> | null = null
  let queued = false

  const start = (): Promise<unknown> => {
    if (active) {
      queued = true
      return active
    }
    queued = false
    let current: Promise<unknown>
    try { current = Promise.resolve(run()) } catch (err) { current = Promise.reject(err) }
    active = current
    void current.finally(() => {
      if (active !== current) return
      active = null
      if (queued) {
        queued = false
        void start().catch(() => {})
      }
    }).catch(() => {})
    return current
  }
  return start
}
