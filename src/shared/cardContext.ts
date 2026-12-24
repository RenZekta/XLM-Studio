// What a card's expressions can see. The renderer builds it from live data for
// the editor; the main process builds it from the same sources for a launch,
// so a preview and a launch resolve a card the same way.

import type { CpuInfo, GgufMetadata, SystemRamInfo, VramInfo } from './types'
import type { ExprAppFunction } from './cardExpr'

export type CardOs = 'windows' | 'macos' | 'linux'

export interface CardGpu { name: string; totalMB: number; freeMB: number }

export interface CardSystem {
  os: CardOs
  ram: { totalMB: number; freeMB: number }
  vram: { totalMB: number; freeMB: number; gpus: CardGpu[] }
  cpu: { physicalCores: number; logicalCores: number; name: string }
}

export interface CardModel {
  path: string
  fileName: string
  sizeMB: number
  arch: string | null
  contextLength: number | null
  layers: number | null
  expertCount: number | null
  // Experts used per token; null when the file does not say.
  expertUsedCount: number | null
  hiddenSize: number | null
  headCount: number | null
  kvHeads: number | null
  isMoe: boolean
  // The file carries its own multi-token-prediction head (speculative decoding without a draft model).
  hasMtp: boolean
  // The model file carries its own vision encoder.
  hasVision: boolean
}

// What the app learned from the installed engine itself (CardProbe in engineCard.ts); null where it does not know:
// no build chosen yet, the card has no probe, or this build does not answer it (an older one).
export interface CardEngineFacts {
  // The `general.architecture` names the build loads (`--help-json` of Ares).
  architectures: string[] | null
}

export interface CardContext {
  args: Record<string, unknown>
  system: CardSystem
  model: CardModel | null
  engine: CardEngineFacts
  overrides: { port: number | null; host: string | null; apiKeySet: boolean; engine: Record<string, unknown>; defaultContext: number | null; autoVision?: boolean }
  template: { name: string; port: number }
  // What the app computes for expressions (cardExpr.EXPR_APP_FUNCTIONS); left out where the app is not running.
  app?: Partial<Record<ExprAppFunction, (...args: unknown[]) => unknown>>
}

export const PLATFORM_OS: Record<string, CardOs> = { win32: 'windows', darwin: 'macos', linux: 'linux' }

export function emptySystem(platform: string = 'linux'): CardSystem {
  return {
    os: PLATFORM_OS[platform] ?? 'linux',
    ram: { totalMB: 0, freeMB: 0 },
    vram: { totalMB: 0, freeMB: 0, gpus: [] },
    cpu: { physicalCores: 0, logicalCores: 0, name: '' }
  }
}

export function emptyCardContext(platform: string = 'linux'): CardContext {
  return {
    args: {},
    system: emptySystem(platform),
    model: null,
    engine: { architectures: null },
    overrides: { port: null, host: null, apiKeySet: false, engine: {}, defaultContext: null },
    template: { name: '', port: 0 }
  }
}

export function buildSystemContext(
  platform: string,
  ram: SystemRamInfo | null | undefined,
  vram: VramInfo | null | undefined,
  cpu: CpuInfo | null | undefined
): CardSystem {
  const sys = emptySystem(platform)
  if (ram) sys.ram = { totalMB: ram.totalRAMMB || 0, freeMB: ram.freeRAMMB || 0 }
  if (vram && vram.totalVRAMMB > 0) {
    // The app reads one memory pool; a card sees it as a single GPU.
    sys.vram = {
      totalMB: vram.totalVRAMMB, freeMB: vram.freeVRAMMB,
      gpus: [{ name: vram.gpuName ?? 'GPU', totalMB: vram.totalVRAMMB, freeMB: vram.freeVRAMMB }]
    }
  }
  if (cpu) sys.cpu = { physicalCores: cpu.physicalCores, logicalCores: cpu.logicalCores, name: cpu.modelName }
  return sys
}

function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

export function buildModelContext(modelPath: string, meta: Partial<GgufMetadata> | null | undefined): CardModel | null {
  if (!modelPath) return null
  return {
    path: modelPath,
    fileName: baseName(modelPath),
    sizeMB: meta?.fileSizeMB ?? 0,
    arch: meta?.architecture ?? null,
    contextLength: meta?.contextLength ?? null,
    layers: meta?.blockCount ?? null,
    expertCount: meta?.expertCount ?? null,
    expertUsedCount: meta?.expertUsedCount ?? null,
    hiddenSize: meta?.hiddenSize ?? null,
    headCount: meta?.headCount ?? null,
    kvHeads: meta?.kvHeads ?? null,
    isMoe: !!meta?.isMoe || (meta?.expertCount ?? 0) > 0,
    hasMtp: !!meta?.hasNativeMtp,
    hasVision: !!meta?.hasVision
  }
}
