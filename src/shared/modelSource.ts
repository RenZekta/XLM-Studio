import type { ModelGroup } from './types'

function segments(p: string): string[] {
  return p.split(/[/\\]/).filter(Boolean)
}

// The name of the models folder a group was detected in: its last segment, with the one before it
// when two listed folders end the same way.
export function modelRootLabel(group: ModelGroup, groups: readonly ModelGroup[]): string {
  const root = group.rootPath
  if (!root) return ''
  const parts = segments(root)
  const last = parts[parts.length - 1] ?? root
  const clash = groups.some(g => g.rootPath && g.rootPath !== root && segments(g.rootPath).pop() === last)
  return clash && parts.length > 1 ? `${parts[parts.length - 2]}/${last}` : last
}

// The heading a model's folder gets in the model menu: the folder, and the models folder it was
// found in, unless the model sits directly in that models folder.
export function modelGroupLabel(group: ModelGroup, groups: readonly ModelGroup[]): string {
  const root = modelRootLabel(group, groups)
  const sameFolder = !!group.rootPath && segments(group.rootPath).join('/') === segments(group.folderPath).join('/')
  return `${group.folder}${root && !sameFolder ? ` (${root})` : ''}${group.mmproj ? ' [has mmproj]' : ''}`
}
