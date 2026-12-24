import type { MmprojOffloadMode } from './types'

// Template arg holding the per-Template choice. It is an internal "__" key:
// it never reaches llama-server itself, the resolved --no-mmproj-offload flag
// does.
export const MMPROJ_OFFLOAD_MODE_KEY = '__mmprojOffloadMode'

// Set while the projector path is the user's own pick (Manual selection): the detected file never replaces it.
export const MMPROJ_PINNED_KEY = '__mmproj_pinned'

export function getMmprojOffloadMode(args: Record<string, any> | undefined): MmprojOffloadMode {
  const v = args?.[MMPROJ_OFFLOAD_MODE_KEY]
  return v === 'disabled' || v === 'enabled' ? v : 'follow'
}

// Whether the projector should live in RAM for this Template: its own pin
// wins, otherwise the global switch (on unless explicitly turned off).
export function resolveMmprojOffloadToRam(mode: MmprojOffloadMode, globalToRam: boolean | undefined): boolean {
  if (mode === 'enabled') return true
  if (mode === 'disabled') return false
  return globalToRam !== false
}

// Strata's own automatic choice puts the image encoder on the GPU from 24 GB of
// VRAM. XLM Studio keeps it on the CPU unless the person chose otherwise.
export function applyStrataVisionDefault(engine: string | undefined, flags: string[], globalToRam: boolean | undefined): void {
  if (engine === 'strata' && globalToRam !== false && !flags.includes('--vision')) flags.push('--vision', 'cpu')
}

// Appends --no-mmproj-offload to a flat CLI flag list when the resolved
// setting is "RAM" and a projector is actually in use. --mmproj-offload is
// never emitted: GPU offload is llama-server's default, so "off" means no
// flag at all. With the projector in RAM, --mmproj-device is dropped.
// Idempotent and a no-op without an mmproj flag.
export function applyMmprojOffloadFlag(
  flags: string[],
  args: Record<string, any> | undefined,
  globalToRam: boolean | undefined
): void {
  const hasMmproj = flags.includes('--mmproj') || flags.includes('-mm')
  if (!hasMmproj) return
  const toRam = resolveMmprojOffloadToRam(getMmprojOffloadMode(args), globalToRam)
  if (toRam && !flags.includes('--no-mmproj-offload')) flags.push('--no-mmproj-offload')
  // A projector in RAM has no GPU to pick, so a stored device is not passed.
  if (toRam) {
    const i = flags.indexOf('--mmproj-device')
    if (i !== -1) flags.splice(i, 2)
  }
}
