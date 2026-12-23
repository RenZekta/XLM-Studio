import { registerCardEngines } from '../../../shared/engines'
import { cardToEngineDef, type EngineCard, type EngineCardInfo } from '../../../shared/engineCard'

// The cards of the engines the app runs itself (llama.cpp, Strata), for the editors that read rules from them.
const natives = new Map<string, EngineCard>()
export const nativeCardOf = (id: string): EngineCard | null => natives.get(id) ?? null

// Makes the loaded cards known to the renderer's engine registry. A custom
// card follows a built-in one in the list and takes its place by id.
export async function loadEngineCards(): Promise<EngineCardInfo[]> {
  const infos = await window.api.getEngineCards()
  natives.clear()
  for (const info of infos) if (info.card && info.native) natives.set(info.card.id, info.card)
  const byId = new Map<string, EngineCard>()
  // The card of an engine the app runs itself (llama.cpp, Strata) is no engine to register.
  for (const info of infos) if (info.card && !info.native) byId.set(info.card.id, info.card)
  registerCardEngines(Array.from(byId.values(), cardToEngineDef), Object.fromEntries(Array.from(natives, ([id, c]) => [id, c.priority])))
  return infos
}
