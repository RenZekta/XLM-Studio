import { spawn } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { userInfo } from 'os'

// Who may use the web UI: someone who knows the password of the account XLM Studio runs as. The operating system
// checks it; nothing of it is stored. A device that signed in keeps a random token in a cookie.

export function accountName(): string {
  return userInfo().username
}

function run(command: string, args: string[], stdin: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    let out = ''
    const timer = setTimeout(() => proc.kill(), 20_000)
    proc.stdout.on('data', d => { out += d })
    proc.on('error', e => { clearTimeout(timer); reject(e) })
    proc.on('close', code => { clearTimeout(timer); resolve({ code, out: out.trim() }) })
    proc.stdin.on('error', () => { /* the check ended before reading everything */ })
    proc.stdin.end(stdin)
  })
}

// The password reaches each checker on its standard input, never in its arguments, which other users can list.
const WINDOWS_CHECK = `
$ErrorActionPreference = 'Stop'
$pass = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))
Add-Type -Namespace Xlm -Name Logon -MemberDefinition '[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool LogonUserW(string user, string domain, string password, int type, int provider, out IntPtr token);'
$token = [IntPtr]::Zero
if ([Xlm.Logon]::LogonUserW($env:USERNAME, $env:USERDOMAIN, $pass, 3, 0, [ref]$token)) { exit 0 }
if ([Xlm.Logon]::LogonUserW($env:USERNAME, '.', $pass, 3, 0, [ref]$token)) { exit 0 }
exit 1
`

function macScript(user: string, password: string): string {
  return [
    "ObjC.import('OpenDirectory')",
    'const node = $.ODNode.nodeWithSessionTypeError($.ODSession.defaultSession, 0x2201, null)',
    `const record = node.recordWithRecordTypeNameAttributesError('dsRecTypeStandard:Users', ${JSON.stringify(user)}, null, null)`,
    `record.verifyPasswordError(${JSON.stringify(password)}, null) ? 'ok' : 'no'`
  ].join('\n')
}

export async function verifyOsPassword(password: string, platform = process.platform, user = accountName()): Promise<boolean> {
  if (!password || password.length > 1024 || password.includes('\0') || /[\r\n]/.test(password)) return false
  if (platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_CHECK, 'utf16le').toString('base64')
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], Buffer.from(password, 'utf8').toString('base64') + '\n')
    return r.code === 0
  }
  if (platform === 'darwin') {
    const r = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-'], macScript(user, password))
    return r.code === 0 && r.out === 'ok'
  }
  // PAM's own helper: it lets an account check its password without root and without sudo (a NOPASSWD sudo rule
  // would accept any password).
  const helper = ['/usr/sbin/unix_chkpwd', '/sbin/unix_chkpwd', '/usr/bin/unix_chkpwd', '/run/wrappers/bin/unix_chkpwd'].find(p => existsSync(p))
  if (!helper) throw new Error('unix_chkpwd (part of PAM) was not found, so the password cannot be checked')
  // unix_chkpwd reads the password from stdin only when stdin is a pipe or a terminal; Node's spawned
  // stdio is a socket, which it passes over in favor of /dev/tty that a web server lacks. sh relays
  // stdin to the helper through a real pipe; the password still never enters argv.
  const relay = 'IFS= read -r pw; printf "%s\\0" "$pw" | exec "$@"'
  return (await run('/bin/sh', ['-c', relay, '-', helper, user, 'nonull'], `${password}\n`)).code === 0
}

const WINDOW_MS = 15 * 60_000
const PER_ADDRESS = 5
const IN_ALL = 20

// Counted when an attempt starts, so parallel guesses cannot slip past; a right password clears its address.
export class LoginLimiter {
  private attempts: Array<{ address: string; at: number }> = []

  take(address: string, now = Date.now()): boolean {
    this.attempts = this.attempts.filter(a => now - a.at < WINDOW_MS)
    if (this.attempts.length >= IN_ALL || this.attempts.filter(a => a.address === address).length >= PER_ADDRESS) return false
    this.attempts.push({ address, at: now })
    return true
  }

  succeeded(address: string): void {
    this.attempts = this.attempts.filter(a => a.address !== address)
  }
}

export const SESSION_DAYS = 90

export class Sessions {
  private map = new Map<string, number>()

  constructor(private file: string | null) {
    if (!file) return
    try {
      for (const [hash, expires] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) this.map.set(hash, Number(expires))
    } catch { /* none saved yet */ }
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex')
  }

  private save(): void {
    if (!this.file) return
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.map)), { mode: 0o600 })
  }

  create(now = Date.now()): string {
    const token = randomBytes(32).toString('base64url')
    this.map.set(this.hash(token), now + SESSION_DAYS * 86_400_000)
    this.save()
    return token
  }

  valid(token: string | undefined, now = Date.now()): boolean {
    return !!token && (this.map.get(this.hash(token)) ?? 0) > now
  }

  revoke(token: string): void {
    if (this.map.delete(this.hash(token))) this.save()
  }

  revokeAll(): void {
    this.map.clear()
    this.save()
  }

  count(now = Date.now()): number {
    return [...this.map.values()].filter(e => e > now).length
  }
}
