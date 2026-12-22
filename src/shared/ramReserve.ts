// Model Loading Guardrail: a fixed amount of RAM is held back from every
// memory pool the app budgets with (AutoFit, quick presets, MoE splits, Strata
// plans, card expressions), so a launch never plans onto the machine's last
// fraction of RAM. Both the total and the free figure shrink — the pool is
// what may be relied on, not only what is idle right now. Displayed figures
// (Monitoring, the free-RAM tools) stay raw; only budgets see the reserve.

export const GUARDRAIL_DEFAULT_GB = 0.5

export interface RamPool {
  totalRAMMB: number
  freeRAMMB: number
}

export function reservedSystemRam(ram: RamPool | null | undefined, reserveGB?: number): RamPool | null {
  if (!ram) return null
  const reserveMB = Math.max(0, Math.round((reserveGB ?? GUARDRAIL_DEFAULT_GB) * 1024))
  return {
    totalRAMMB: Math.max(0, ram.totalRAMMB - reserveMB),
    freeRAMMB: Math.max(0, ram.freeRAMMB - reserveMB)
  }
}
