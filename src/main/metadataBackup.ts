import { existsSync, promises as fsp } from 'fs'
import { dirname, isAbsolute, join, relative, sep } from 'path'

// A copy of the metadata cache inside each models folder, keyed by the path
// within it. The app's own cache drops a model it can no longer see and is
// keyed by absolute path; this copy survives an unplugged drive, a moved
// folder or a reinstall.

export const METADATA_BACKUP_FILE = '.xlm-studio-metadata.json'

type Meta = Record<string, any>
interface Entry { size: number; meta: Meta }

function inside(folder: string, path: string): string | null {
  const rel = relative(folder, path)
  return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel.split(sep).join('/') : null
}

async function read(folder: string): Promise<Record<string, Entry>> {
  try {
    const models = JSON.parse(await fsp.readFile(join(folder, METADATA_BACKUP_FILE), 'utf-8'))?.models
    return models && typeof models === 'object' ? models : {}
  } catch {
    return {}
  }
}

async function write(folder: string, models: Record<string, Entry>): Promise<void> {
  const file = join(folder, METADATA_BACKUP_FILE)
  try {
    await fsp.writeFile(`${file}.tmp`, JSON.stringify({ models }), 'utf-8')
    await fsp.rename(`${file}.tmp`, file)
  } catch { /* a read-only folder keeps no copy */ }
}

export async function restoreMetadata(folders: string[], path: string, schema: number): Promise<Meta | null> {
  for (const folder of folders) {
    const key = inside(folder, path)
    if (!key) continue
    const entry = (await read(folder))[key]
    if (!entry || entry.meta?.schemaVersion !== schema) continue
    try {
      // Another file under the same name is read afresh.
      if ((await fsp.stat(path)).size === entry.size) return entry.meta
    } catch { return null }
  }
  return null
}

export async function backupMetadata(folders: string[], cache: Record<string, Meta>): Promise<void> {
  for (const folder of folders) {
    const models = await read(folder)
    const before = JSON.stringify(models)
    for (const [path, meta] of Object.entries(cache)) {
      const key = inside(folder, path)
      if (!key) continue
      try { models[key] = { size: (await fsp.stat(path)).size, meta } } catch { /* out of reach: the old copy stays */ }
    }
    // A file gone from a folder that is still there was deleted; a missing folder may only be unmounted.
    for (const key of Object.keys(models)) {
      const path = join(folder, key)
      if (!existsSync(path) && existsSync(dirname(path))) delete models[key]
    }
    if (JSON.stringify(models) === before) continue
    await write(folder, models)
  }
}

export async function removeMetadataBackupEntries(folders: string[], paths: string[]): Promise<void> {
  for (const folder of folders) {
    const models = await read(folder)
    const keys = paths.map(p => inside(folder, p)).filter((k): k is string => !!k && k in models)
    if (!keys.length) continue
    for (const key of keys) delete models[key]
    await write(folder, models)
  }
}

export async function removeMetadataBackups(folders: string[]): Promise<void> {
  await Promise.all(folders.map(f => fsp.rm(join(f, METADATA_BACKUP_FILE), { force: true }).catch(() => {})))
}
