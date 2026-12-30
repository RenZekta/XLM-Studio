// A settings file that cannot be read (damaged, or a field that cannot be migrated) is read as
// the defaults, and the next save would write the defaults over it, and everything the person
// had set would be gone. So the file is copied aside first, the last settings that saved
// cleanly are mirrored beside it, and short-lived file locks are retried instead of being
// treated as a broken file.

import { existsSync, writeFileSync, renameSync, unlinkSync } from 'fs'
import { promises as fsp } from 'fs'
import { basename, dirname, join } from 'path'

// The copy is named after the file's modification time, so a file that fails on every load is
// kept once, not once per load. Returns the copy's path, or null when there was nothing to keep.
export async function keepUnreadableSettings(settingsPath: string): Promise<string | null> {
  try {
    if (!existsSync(settingsPath)) return null
    const stamp = Math.round((await fsp.stat(settingsPath)).mtimeMs)
    const stem = basename(settingsPath).replace(/\.json$/i, '')
    const copy = join(dirname(settingsPath), `${stem}.unreadable-${stamp}.json`)
    if (existsSync(copy)) return copy
    await fsp.copyFile(settingsPath, copy)
    return copy
  } catch {
    return null
  }
}

export function lastGoodSettingsPath(settingsPath: string): string {
  const stem = basename(settingsPath).replace(/\.json$/i, '')
  return join(dirname(settingsPath), `${stem}.last-good.json`)
}

// Windows holds a file briefly for its own reasons (antivirus real-time scans, the indexer,
// sync clients) and those locks surface as EPERM/EBUSY on a read or rename and clear on
// their own. ENOENT is included too: a file that exists can read as missing while a sync
// client has it aside. Callers decide separately whether a still-missing file is a fresh
// install, so nothing is lost by trying a few times first.
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES', 'EMFILE', 'ENFILE', 'UNKNOWN', 'ENOENT'])

function isTransient(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code
  return typeof code === 'string' && TRANSIENT.has(code)
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

async function retry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn() }
    catch (err) {
      if (i >= attempts || !isTransient(err)) throw err
      await wait(100 * i)
    }
  }
}

export async function readTextWithRetry(settingsPath: string): Promise<string> {
  return retry(() => fsp.readFile(settingsPath, 'utf-8'))
}

// Write-then-rename in the same folder: an update closing the app, a crash, or a lost disk
// write in the middle of a plain write leaves a truncated JSON that then fails to load.
export async function writeJsonAtomic(settingsPath: string, text: string): Promise<void> {
  const tmp = `${settingsPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await retry(async () => {
      await fsp.writeFile(tmp, text)
      await fsp.rename(tmp, settingsPath)
    })
  } catch (err) {
    try { await fsp.unlink(tmp) } catch {}
    throw err
  }
}

export function writeFileSyncAtomic(settingsPath: string, text: string): void {
  const tmp = `${settingsPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  for (let i = 1; ; i++) {
    try {
      writeFileSync(tmp, text)
      renameSync(tmp, settingsPath)
      return
    } catch (err) {
      try { unlinkSync(tmp) } catch {}
      if (i >= 5 || !isTransient(err)) throw err
      sleepSync(100 * i)
    }
  }
}

// A packaged Windows app has nowhere for console.error at startup to go, so the reason a
// load fell back is written beside the settings; keepUnreadableSettings keeps the content,
// this keeps what went wrong with it. Many loads hit the same problem at once, so writes take
// turns, the file is swapped in whole (never seen empty), and a problem is noted once per run.
const noted = new Set<string>()
let noting: Promise<void> = Promise.resolve()

export function noteSettingsProblem(settingsPath: string, message: string): Promise<void> {
  const stem = basename(settingsPath).replace(/\.json$/i, '')
  const log = join(dirname(settingsPath), `${stem}.problem.log`)
  const key = `${log}\n${message}`
  if (noted.has(key)) return noting
  noted.add(key)
  noting = noting.then(async () => {
    try {
      const prev = existsSync(log) ? (await fsp.readFile(log, 'utf-8')).slice(-4000) : ''
      await writeJsonAtomic(log, `${prev}${new Date().toISOString()}  ${message}\n`)
    } catch { noted.delete(key) }
  })
  return noting
}
