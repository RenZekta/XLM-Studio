// When an engine install the app made may be deleted without being asked, and which
// installs a Template keeps alive. A folder put into the engines folder by hand
// is never deleted automatically.

export interface EngineCleanupSettings {
  // Removing an engine from the Engine Tracker also deletes the files the app installed for it.
  removeFilesWithTracker: boolean
  // An older install a Template is pinned to is kept until that Template is pinned to the latest.
  keepPinnedVersions: boolean
  // Such an install stays after no Template uses it, until it is deleted by hand.
  keepForManualCleanup: boolean
}

export const DEFAULT_ENGINE_CLEANUP: EngineCleanupSettings = {
  removeFilesWithTracker: true,
  keepPinnedVersions: false,
  keepForManualCleanup: false
}

export interface InstallRef {
  engine?: string
  backendKey: string
  backendType: string | null
  // The version folder's name, which is what a Template pins.
  name: string
}

export interface PinRef {
  engine?: string | null
  backendKey?: string | null
  backendType?: string | null
  backendVersion?: string | null
}

// Whether a Template's pin names this install. A pin saved before repos and
// backend types were recorded names a llama.cpp version only.
export function pinNamesInstall(pin: PinRef, install: InstallRef, canonicalKey: (key: string) => string = k => k): boolean {
  if (!pin.backendVersion || pin.backendVersion !== install.name) return false
  if (pin.backendKey) {
    if (canonicalKey(pin.backendKey) !== install.backendKey) return false
    return pin.backendType === undefined || (pin.backendType ?? null) === install.backendType
  }
  return (pin.engine ?? 'llama.cpp') === 'llama.cpp' && (install.engine ?? 'llama.cpp') === 'llama.cpp'
}

export interface DeletionInput {
  tracked: boolean
  pinnedByTemplate: boolean
  kept: boolean
}

export interface DeletionVerdict {
  delete: boolean
  // Remember on the install that it was kept for a Template.
  markKept: boolean
}

// The verdict for an install that a newer one has replaced.
export function oldInstallVerdict(s: EngineCleanupSettings, i: DeletionInput): DeletionVerdict {
  if (!i.tracked) return { delete: false, markKept: false }
  if (!s.keepPinnedVersions) return { delete: true, markKept: false }
  if (i.pinnedByTemplate) return { delete: false, markKept: true }
  if (s.keepForManualCleanup && i.kept) return { delete: false, markKept: false }
  return { delete: true, markKept: false }
}
