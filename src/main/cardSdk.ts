// The SDK an engine card is built and run with (`engine.sdk`): ROCm for a HIP engine, CUDA for a
// CUDA one. A build script of the engine looks for the compiler on the PATH (hipcc, nvcc), and the
// engine looks for the SDK's libraries when it runs, but the SDK the app keeps in the engines
// folder, or a system one that is not on the PATH, is not in the environment the app itself runs
// in (setting Add build tools to PATH changes the user's PATH, which a running app does not
// see). So the app puts the SDK in front of the PATH for the install steps and the launch, as it
// does for the builds it makes itself.

import type { EngineCard } from '../shared/engineCard'
import { cudaRuntimeEnv, cudaToolchain, findCudaRoot } from './cudaSdk'
import { installCudaRedist } from './cudaRedist'
import type { DownloadHooks } from './cudaInstaller'
import { findInstalledRocm, rocmRuntimeEnv, rocmToolchain, systemHipRoot } from './rocmSdk'

export type CardSdkKind = NonNullable<EngineCard['engine']['sdk']>

export interface CardSdk {
  kind: CardSdkKind
  label: string
  // The SDK folder, null when none was found.
  root: string | null
  // For the install steps: the SDK's compiler and the variables that point to it.
  buildEnv: Record<string, string>
  // For the engine while it runs: the SDK's libraries.
  runtimeEnv: Record<string, string>
}

const LABELS: Record<CardSdkKind, string> = { rocm: 'ROCm SDK', cuda: 'CUDA toolkit' }

// `minVersion`: the oldest release the engine builds with (a toolkit older than it is as good as none).
export function cardSdk(kind: CardSdkKind, enginesFolder: string, platform: string = process.platform, minVersion?: string): CardSdk {
  const label = LABELS[kind]
  if (kind === 'cuda') {
    const root = findCudaRoot(undefined, minVersion, enginesFolder)?.root ?? null
    return root
      ? { kind, label, root, buildEnv: cudaToolchain(root, platform).env, runtimeEnv: cudaRuntimeEnv(root, platform) }
      : { kind, label, root, buildEnv: {}, runtimeEnv: {} }
  }
  // The SDK the app downloaded, else a ROCm installed on the machine (/opt/rocm, HIP_PATH, a hipcc on the PATH).
  const root = findInstalledRocm(enginesFolder)?.root ?? systemHipRoot()
  return root
    ? { kind, label, root, buildEnv: rocmToolchain(root, platform).env, runtimeEnv: rocmRuntimeEnv(root, platform) }
    : { kind, label, root, buildEnv: {}, runtimeEnv: {} }
}

// The line the install log gets about it.
export function cardSdkNote(sdk: CardSdk): string {
  return sdk.root
    ? `Using the ${sdk.label} at ${sdk.root}`
    : sdk.kind === 'cuda'
      ? `Warning: no ${sdk.label} that fits was found in the engines folder or on this system, so the build will probably fail. Install one from https://developer.nvidia.com/cuda-downloads and run the install again.`
      : `Warning: no ${sdk.label} was found in the engines folder or on this system, so the build will probably fail. Install one (the app can download the ROCm SDK for a source build of a ROCm llama.cpp) and run the install again.`
}

// The SDK for an install, installing it first where the app can and none fits: the CUDA toolkit on Linux comes
// from NVIDIA's archives (cudaRedist.ts, no root needed). A failed install is returned as `error`, so that the
// engine's build is not started to fail on a missing compiler.
export async function prepareCardSdk(
  kind: CardSdkKind, minVersion: string | undefined, enginesFolder: string, hooks: DownloadHooks,
  deps: { install?: typeof installCudaRedist; platform?: string } = {}
): Promise<{ sdk: CardSdk; error?: string }> {
  const platform = deps.platform ?? process.platform
  const sdk = cardSdk(kind, enginesFolder, platform, minVersion)
  if (sdk.root || kind !== 'cuda' || platform !== 'linux') return { sdk }
  hooks.log(`No ${sdk.label}${minVersion ? ` ${minVersion} or newer` : ''} was found, so the app installs one from NVIDIA's archives (no administrator rights needed).`, true)
  const res = await (deps.install ?? installCudaRedist)({ rootDir: enginesFolder, minVersion }, hooks)
  if (!res.ok) return { sdk, error: res.error === 'Cancelled' ? 'Cancelled' : `The CUDA toolkit could not be installed: ${res.error}` }
  return { sdk: cardSdk(kind, enginesFolder, platform, minVersion) }
}
