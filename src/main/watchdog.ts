import { spawn, spawnSync } from 'child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { relaunchTarget, systemdRunArgs, RT_REEXEC_MARKER } from '../shared/rtLimits'
import { POSIX_GUARD, WINDOWS_GUARD } from '../shared/watchdog'

// "Keep XLM Studio open": the guard process (shared/watchdog.ts), and the record of running
// engines, so a reopened app can end the ones its predecessor left holding memory and ports.

let markerPath = ''
let enginesPath = ''
let armed = false

export function initWatchdog(appRoot: string): void {
  markerPath = join(appRoot, 'watchdog.armed')
  enginesPath = join(appRoot, 'running-engines.json')
}

export const keepOpenArmed = (): boolean => armed

export function armWatchdog(): void {
  if (armed) return
  const target = relaunchTarget(process.env, process.execPath)
  if (!target) return
  const argv = process.argv.slice(1)
  writeFileSync(markerPath, String(process.pid))
  armed = true
  if (process.platform === 'win32') {
    // detached keeps the guard outside the job object that dies with the app.
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(WINDOWS_GUARD, 'utf16le').toString('base64')], {
      detached: true, stdio: 'ignore', windowsHide: true,
      env: { ...process.env, XLM_WD_MARKER: markerPath, XLM_WD_PID: String(process.pid), XLM_WD_TARGET: target, XLM_WD_ARGS: argv.map(a => `"${a}"`).join(' ') }
    }).on('error', () => {}).unref()
    return
  }
  // Run from a file: systemd-run would expand the $ signs of a script passed as an argument.
  const script = join(dirname(markerPath), 'watchdog.sh')
  writeFileSync(script, POSIX_GUARD)
  const shell = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
  const args = [script, markerPath, String(process.pid), target, ...argv]
  if (process.platform === 'linux' && process.env.XDG_RUNTIME_DIR) {
    // A unit of its own: systemd-oomd kills a whole cgroup, and the guard must not be in the app's.
    const run = systemdRunArgs(shell, args, { ...process.env, [RT_REEXEC_MARKER]: undefined })
    run.splice(run.indexOf('--'), 0, `--working-directory=${process.cwd()}`)
    if (spawnSync('systemd-run', run, { timeout: 10000, stdio: 'ignore' }).status === 0) return
  }
  spawn(shell, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

export function disarmWatchdog(): void {
  armed = false
  try { unlinkSync(markerPath) } catch { /* not armed */ }
}

// Makes engines the first choice of the Linux OOM killer, ahead of the app and the desktop.
export function preferAsOomVictim(pid: number | undefined): void {
  if (!armed || !pid || process.platform !== 'linux') return
  try { writeFileSync(`/proc/${pid}/oom_score_adj`, '800') } catch { /* the engine already exited */ }
}

export interface RunningEngine { pid: number; dir: string }

export function recordEngines(engines: RunningEngine[]): void {
  try { writeFileSync(enginesPath, JSON.stringify(engines)) } catch { /* cleanup is best effort */ }
}

// The pid is only trusted while its command line still names the engine's folder.
function runsFrom(pid: number, dir: string): boolean {
  if (process.platform === 'linux') {
    try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(dir) } catch { return false }
  }
  const out = process.platform === 'win32'
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; "$($p.ExecutablePath) $($p.CommandLine)"`], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    : spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 })
  return String(out.stdout ?? '').toLowerCase().includes(dir.toLowerCase())
}

export function killLeftoverEngines(): number {
  let list: RunningEngine[] = []
  try { list = JSON.parse(readFileSync(enginesPath, 'utf8')) } catch { return 0 }
  let killed = 0
  for (const e of list) {
    if (!Number.isInteger(e?.pid) || e.pid <= 1 || !e.dir || !runsFrom(e.pid, e.dir)) continue
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(e.pid), '/T', '/F'], { windowsHide: true })
    else {
      try { process.kill(-e.pid, 'SIGKILL') } catch { try { process.kill(e.pid, 'SIGKILL') } catch { continue } }
    }
    killed++
  }
  recordEngines([])
  return killed
}
