// Choosing what to install for an engine without asking: the build type that suits
// this machine's GPU out of the types on offer (release assets or build types).

// Types, best first, for each GPU maker. A type matches by its name or by a
// "name-version" form (cuda-12.4).
const ORDER: Record<string, string[]> = {
  nvidia: ['cuda', 'vulkan', 'cpu'],
  amd: ['rocm', 'hip', 'vulkan', 'cpu'],
  intel: ['sycl', 'vulkan', 'cpu'],
  apple: ['metal', 'cpu'],
  other: ['vulkan', 'cpu']
}

export function gpuMakerOf(vendor: string | null | undefined, platform: string): keyof typeof ORDER {
  const v = (vendor ?? '').toLowerCase()
  if (platform === 'darwin') return 'apple'
  if (v.includes('nvidia')) return 'nvidia'
  if (v.includes('amd') || v.includes('ati') || v.includes('radeon')) return 'amd'
  if (v.includes('intel')) return 'intel'
  return 'other'
}

function versionOf(type: string): number[] {
  return (/-(\d+(?:\.\d+)*)$/.exec(type)?.[1] ?? '').split('.').filter(Boolean).map(Number)
}

// Among several versions of one type: the newest series below CUDA 13 (which needs a recent
// driver and dropped older GPUs) when there is one, else the newest.
function bestOfFamily(family: string[]): string {
  const sorted = [...family].sort((a, b) => {
    const [x, y] = [versionOf(a), versionOf(b)]
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((y[i] ?? 0) !== (x[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0)
    return 0
  })
  return sorted.find(t => (versionOf(t)[0] ?? 0) < 13) ?? sorted[0]
}

// The type to install, or null when none of those offered suits the machine.
export function pickEngineType(offered: string[], vendor: string | null | undefined, platform: string): string | null {
  for (const want of ORDER[gpuMakerOf(vendor, platform)]) {
    const family = offered.filter(t => t === want || t.startsWith(`${want}-`))
    if (family.length) return bestOfFamily(family)
  }
  return offered.length ? offered[0] : null
}

// A type the caller named, matched against those on offer: exactly, or by its name when
// only versioned ones are offered ("cuda" -> the best "cuda-12.4").
export function matchEngineType(offered: string[], wanted: string): string | null {
  const w = wanted.trim().toLowerCase()
  const exact = offered.find(t => t.toLowerCase() === w)
  if (exact) return exact
  const family = offered.filter(t => t.toLowerCase().startsWith(`${w}-`))
  return family.length ? bestOfFamily(family) : null
}
