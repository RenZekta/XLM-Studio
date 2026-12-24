import { execFile, spawn } from 'child_process'
import { promises as fsp } from 'fs'
import { homedir, tmpdir } from 'os'
import { delimiter, dirname, join } from 'path'

// Opening a harness from XLM Studio: each is a terminal program (dsh serves a
// web page from one), so it gets a terminal window of its own.

export function processCommandLines(): Promise<string[]> {
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }']]
    : ['ps', ['-A', '-o', 'args=']]
  return new Promise((resolve, reject) => {
    execFile(cmd as string, args as string[], { timeout: 20000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(String(stdout).split(/\r?\n/).map(l => l.trim()).filter(Boolean))
    })
  })
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

// Spawns detached so the window outlives XLM Studio; false when the program is not there.
function start(cmd: string, args: string[], verbatim = false): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd: homedir(), detached: true, stdio: 'ignore', windowsVerbatimArguments: verbatim })
    child.once('error', () => resolve(false))
    child.once('spawn', () => { child.unref(); resolve(true) })
  })
}

const LINUX_TERMINALS: [string, string[]][] = [
  ['x-terminal-emulator', ['-e']], ['gnome-terminal', ['--']], ['ptyxis', ['--']], ['kgx', ['--']], ['konsole', ['-e']],
  ['xfce4-terminal', ['-x']], ['kitty', []], ['alacritty', ['-e']], ['wezterm', ['start', '--']], ['foot', []], ['xterm', ['-e']]
]

// `args` are fixed strings; `bin` is a path XLM Studio found. Returns an error
// message, or null once a terminal was started.
export async function openInTerminal(title: string, bin: string, args: string[]): Promise<string | null> {
  if (process.platform === 'win32') {
    const line = `/d /c start "${title}" cmd /k ""${bin}" ${args.join(' ')}"`
    return (await start(process.env.ComSpec || 'cmd.exe', [line], true)) ? null : 'No command prompt could be opened.'
  }
  // npm shims start node from the PATH, which an app opened from the desktop may not have.
  const script = `export PATH=${quote(dirname(bin) + delimiter + (process.env.PATH || ''))}; ${[bin, ...args].map(quote).join(' ')}; exec "\${SHELL:-sh}"`
  if (process.platform === 'darwin') {
    const file = join(await fsp.mkdtemp(join(tmpdir(), 'xlm-harness-')), `${title.replace(/[^\w -]/g, '')}.command`)
    await fsp.writeFile(file, `#!/bin/sh\ncd ~\n${script}\n`, { mode: 0o755 })
    return (await start('open', ['-a', 'Terminal', file])) ? null : 'Terminal could not be opened.'
  }
  const custom: [string, string[]][] = process.env.TERMINAL ? [[process.env.TERMINAL, ['-e']]] : []
  for (const [terminal, flags] of [...custom, ...LINUX_TERMINALS]) {
    if (await start(terminal, [...flags, 'sh', '-c', script])) return null
  }
  return 'No terminal emulator was found. Set the TERMINAL environment variable.'
}
