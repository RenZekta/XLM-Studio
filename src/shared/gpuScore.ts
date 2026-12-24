// Ranks the GPU vendors of a machine for engines that share a model format
// (Basalt on CUDA, Caldera on ROCm). A vendor's score is the lowest precision
// its best card computes natively; 0 means no card the engine can run on.

export interface GpuScores {
  cuda: number
  rocm: number
}

export const NO_GPU_SCORES: GpuScores = { cuda: 0, rocm: 0 }

// From nvidia-smi's compute_cap ("8.9"). CUDA 13, which Basalt builds against,
// has nothing below Turing (7.5). Blackwell adds FP4, Ada and Hopper FP8.
export function cudaScore(computeCap: string): number {
  const cap = parseFloat(computeCap)
  // A driver that cannot say still has an NVIDIA card.
  if (!Number.isFinite(cap)) return 1
  if (cap >= 10) return 3
  if (cap >= 8.9) return 2
  return cap >= 7.5 ? 1 : 0
}

// From the LLVM target of a Radeon (see gfxForGpuName). RDNA 4 and the MI300
// line compute FP8; RDNA 2 and 3 stop at FP16/INT8; Caldera has no build for
// RDNA 1 or Vega.
export function rocmScore(gfx: string | null): number {
  // An AMD card XLM Studio cannot name still beats having none.
  if (!gfx) return 0.5
  if (/^gfx(12\d\d|942|950)$/.test(gfx)) return 2
  if (/^gfx(10[3-9]\d|11\d\d|90a|908)$/.test(gfx)) return 1
  return 0
}
