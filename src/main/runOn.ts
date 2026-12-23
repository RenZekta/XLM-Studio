import * as os from 'os'
import { basename } from 'path'
import { engineDef } from '../shared/engines'
import type { RunOn } from '../shared/runOn'

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' }

export function describeRun(engine: string | undefined, backendPath: string): RunOn {
  const parts = backendPath.split(/[/\\]/).filter(Boolean)
  const root = parts.lastIndexOf('engines')
  return {
    os: `${OS_NAMES[process.platform] ?? process.platform} ${os.release()}`,
    host: os.hostname(),
    engine: engineDef(engine).label,
    build: root === -1 ? basename(backendPath) : parts.slice(root + 1).join('/')
  }
}
