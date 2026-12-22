import { app } from 'electron'
import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { RT_REEXEC_MARKER, parseRtTimeLimits, relaunchTarget, rtTimeCapped, systemdRunArgs } from '../shared/rtLimits'

// Linux only. When the real-time CPU limit is capped (see shared/rtLimits.ts),
// starts this app again as a transient systemd user service and exits, so the
// app and every engine it spawns inherit unlimited. Anything uncertain
// returns and the app starts as it would have: a skipped relaunch only costs
// the protection, a wrong exit loses the app. The old process exits only once
// systemd-run has accepted the unit. Setting XLM_STUDIO_RT_REEXEC=1 opts out.
//
// Call before anything takes the single-instance lock: the replacement must be
// able to win it on its first try.
export function relaunchIfRtTimeCapped(): void {
  if (process.platform !== 'linux' || !app.isPackaged || process.env[RT_REEXEC_MARKER]) return
  if (!process.env.XDG_RUNTIME_DIR) return
  let limits
  try {
    limits = parseRtTimeLimits(readFileSync('/proc/self/limits', 'utf8'))
  } catch {
    return
  }
  if (!limits || !rtTimeCapped(limits)) return
  const target = relaunchTarget(process.env, process.execPath)
  if (!target) return
  const run = spawnSync('systemd-run', systemdRunArgs(target, process.argv.slice(1), process.env), { timeout: 10000, stdio: 'ignore' })
  if (run.status === 0) process.exit(0)
}
