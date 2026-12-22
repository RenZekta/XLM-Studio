// What the context size row and the editor's other context logic (the YaRN effect, the memory estimate) both derive
// from a Template's arguments, the global AutoFit settings and the model's native context.

export interface CtxDefaults {
  autoFitYarnAutoScale?: boolean
  autoFitEnabled?: boolean
  autoFitContextLength: number
}

export interface CtxState {
  ignoreCtxOverride: boolean
  // This Template's own "Automatic YaRN scaling control" switch.
  yarnAutoScale: boolean
  // The global "upscale to AutoFit" switch also scales, but only for a Template that is subject to the AutoFit
  // override and only when that override is higher than the model's native context.
  globalYarnUpscale: boolean
  effectiveYarnAutoScale: boolean
  use2xIncrements: boolean
  autoFill: 'off' | 'auto'
  // The slider's end: the model's native context (131072 when unknown), 2 097 152 while YaRN scaling is on.
  sliderMax: number
  // The context the Template asks for (32768 while unset).
  current: number
}

export function contextState(args: Record<string, unknown>, defaults: CtxDefaults, contextLength: number): CtxState {
  const ignoreCtxOverride = args['__ignoreCtxOverride'] === true
  const yarnAutoScale = args['__yarnAutoScale'] === true
  const globalYarnUpscale = !!defaults.autoFitYarnAutoScale && !ignoreCtxOverride &&
    !!defaults.autoFitEnabled && contextLength > 0 && defaults.autoFitContextLength > contextLength
  const effectiveYarnAutoScale = yarnAutoScale || globalYarnUpscale
  const raw = args['--ctx-size']
  return {
    ignoreCtxOverride, yarnAutoScale, globalYarnUpscale, effectiveYarnAutoScale,
    use2xIncrements: args['__ctxUse2xIncrements'] === true,
    autoFill: (args['__autoCtxFill'] as 'off' | 'auto') || 'off',
    sliderMax: effectiveYarnAutoScale ? 2097152 : (contextLength > 0 ? contextLength : 131072),
    current: raw !== undefined && raw !== '' ? Number(raw) : 32768
  }
}
