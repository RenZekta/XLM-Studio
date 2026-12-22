// Engine memory enforcement, the runtime counterpart of the planning reserve
// (shared/ramReserve.ts). The reserve keeps the app from *planning* onto the
// last of the RAM; this holds the engine to the same line while it runs.
// Linux: a cgroup v2 memory.high on the engine's process tree - over it the
// kernel reclaims from that tree and throttles its allocations without
// killing it; an engine's mmap'd weights are clean file pages, so pressure
// simply evicts them and the engine refaults from disk, which is its own
// low-RAM mode. Windows: the process working set is capped to the same
// figure, so an overreach is paged out rather than eaten. macOS: XNU gives a
// user-level process nothing comparable, planning reserve only.
// Everything here is best effort and post-launch: a machine where none of it
// applies runs on the planning budget alone, silently.

import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// MB of RAM the budgets and the runtime limit keep off-limits; 0 = feature off.
export function limitBytesOrNull(totalRAMMB: number, reserveGB: number | undefined): number | null {
  const reserveMB = Math.round((reserveGB ?? 0.5) * 1024)
  if (!(reserveMB > 0) || totalRAMMB <= reserveMB) return null
  return (totalRAMMB - reserveMB) * 1048576
}

// Walk up the ancestors of our own cgroup until a child cgroup there gets the
// memory controller: cgroup v2 lets a cgroup expose controllers to children
// only where the parent slice delegates them, and a cgroup that already hosts
// processes (our own, in a .scope) can never do it. user.slice is the usual
// answer and belongs to the user, so no privilege is needed.
function makeEngineCgroup(): string | null {
  let cur: string
  try {
    const rel = fs.readFileSync('/proc/self/cgroup', 'utf8').match(/^0::(.*)$/m)?.[1]?.trim()
    if (!rel) return null
    cur = path.join('/sys/fs/cgroup', rel)
  } catch { return null }
  for (let level = 0; level < 4; level++) {
    cur = path.dirname(cur)
    const p = path.join(cur, 'xlm-studio-engines')
    try { fs.mkdirSync(p, { recursive: true }) } catch { continue }
    let memory = false
    try { memory = fs.readFileSync(path.join(p, 'cgroup.controllers'), 'utf8').split(/\s+/).includes('memory') } catch { /* unreadable */ }
    if (!memory) { try { fs.rmdirSync(p) } catch { /* reused or gone */ } continue }
    return p
  }
  return null
}

// Called right after the engine spawns; sync on purpose so the cgroup move
// happens before the engine gets far into its model load.
export function applyEngineMemoryLimit(pid: number | undefined, reserveGB: number | undefined, log: (msg: string) => void): void {
  if (!pid || process.platform === 'darwin') return
  const bytes = limitBytesOrNull(Math.round(os.totalmem() / 1048576), reserveGB)
  if (bytes === null) return
  if (process.platform === 'linux') {
    try {
      const cg = makeEngineCgroup()
      if (!cg) return
      fs.writeFileSync(path.join(cg, 'memory.high'), String(bytes))
      fs.writeFileSync(path.join(cg, 'cgroup.procs'), String(pid))
      log(`memory guard: engine held to ${(bytes / 1048576 / 1024).toFixed(1)} GB by cgroup memory.high`)
    } catch { /* no delegation on this machine: the planning reserve stands alone */ }
  } else if (process.platform === 'win32') {
    // MaxWorkingSet64's setter maps to SetProcessWorkingSetSize; over the cap
    // pages are trimmed to the pagefile instead of the process being harmed.
    // One detached best-effort powershell per launch; a failure is invisible.
    const ps = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', `(Get-Process -Id ${pid}).MaxWorkingSet64=${bytes}`],
      { stdio: 'ignore', windowsHide: true })
    ps.on('error', () => { /* no powershell, or the engine already exited */ })
    ps.unref()
  }
}
