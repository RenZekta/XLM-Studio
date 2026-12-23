// RLIMIT_RTTIME is the kernel's budget of real-time CPU time, in microseconds.
// A SCHED_FIFO/SCHED_RR thread that spends more than the hard limit gets its
// whole process SIGKILLed with no other reason shown; past the soft limit it
// gets SIGXCPU. Some desktop sessions start applications with a few hundred
// milliseconds (the audio stack's fallback when RealtimeKit is absent), and
// every engine the app starts inherits it. Raising a hard limit needs
// CAP_SYS_RESOURCE, so the app relaunches itself as a transient systemd user
// service, which starts with the manager's own limits (unlimited by default).

type Env = Record<string, string | undefined>

export const RT_REEXEC_MARKER = 'XLM_STUDIO_RT_REEXEC'

export interface RtTimeLimits {
  soft: number
  hard: number
}

// Reads the "Max realtime timeout" row of /proc/<pid>/limits. Infinity means
// unlimited; null means the row is absent or unreadable (non-Linux, no /proc).
export function parseRtTimeLimits(text: string): RtTimeLimits | null {
  const m = /^Max realtime timeout\s+(\S+)\s+(\S+)\s+us\s*$/m.exec(text)
  if (!m) return null
  const num = (s: string): number => (s === 'unlimited' ? Infinity : Number(s))
  const soft = num(m[1])
  const hard = num(m[2])
  return Number.isNaN(soft) || Number.isNaN(hard) ? null : { soft, hard }
}

export function rtTimeCapped(l: RtTimeLimits): boolean {
  return l.soft !== Infinity || l.hard !== Infinity
}

// What to re-exec. Inside an AppImage process.execPath points into the FUSE
// mount, which disappears with this process; $APPIMAGE names the real file.
// A mount path without $APPIMAGE cannot be started again.
export function relaunchTarget(env: Env, execPath: string): string | null {
  if (env.APPIMAGE) return env.APPIMAGE
  return execPath.startsWith('/tmp/.mount_') ? null : execPath
}

const SYSTEMD_OWNED = /^(INVOCATION_ID|JOURNAL_STREAM|SYSTEMD_.*|NOTIFY_SOCKET|MANAGERPID|MAINPID|LISTEN_.*|WATCHDOG_.*)$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// systemd-run --user hands the command the user manager's environment, not
// the caller's, so the caller's is passed along entry by entry (long form
// only: `-E=NAME=v` would define a variable named "=NAME"). The AppImage
// runtime re-creates its own mount-bound entries, so path segments inside the
// old mount are dropped. The service is not a scope: a scope would run the
// command in this process's own context and apply no limits to it.
// KillMode=process keeps processes the app leaves behind (the updater's
// delayed relaunch) alive when the service's main process exits.
export function systemdRunArgs(target: string, argv: string[], env: Env): string[] {
  const args = [
    '--user', '--collect', '--description=XLM Studio',
    '-p', 'LimitRTTIME=infinity', '-p', 'KillMode=process', '-p', 'OOMPolicy=continue',
    `--setenv=${RT_REEXEC_MARKER}=1`
  ]
  const mount = env.APPDIR
  for (const [name, raw] of Object.entries(env)) {
    if (!raw || name === RT_REEXEC_MARKER || !ENV_NAME.test(name) || SYSTEMD_OWNED.test(name)) continue
    const value = mount ? raw.split(':').filter(part => !part.startsWith(mount)).join(':') : raw
    if (value && !/[\0\n]/.test(value)) args.push(`--setenv=${name}=${value}`)
  }
  return [...args, '--', target, ...argv]
}
