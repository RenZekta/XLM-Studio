import { useEffect, useState } from 'react'
import { engineDef, type EngineId } from '../../../shared/engines'
import type { CardEngineFacts } from '../../../shared/cardContext'

const NOT_KNOWN: CardEngineFacts = { architectures: null }

// What the installed build of an engine says about itself (its card's launch.probe), for the card's rules: the
// architectures an Ares build runs. Asked of the main process, which runs the build once per file and keeps the
// answer, whenever the build changes; until it answers, and for an engine whose card has no probe, nothing is known
// and no rule that needs it fires.
export function useEngineFacts(engine: EngineId, build: { path: string; exe: string } | null | undefined): CardEngineFacts {
  const probes = !!engineDef(engine).card?.launch.probe
  const key = probes && build ? `${engine}|${build.path}|${build.exe}` : null
  const [answer, setAnswer] = useState<{ key: string; facts: CardEngineFacts } | null>(null)

  useEffect(() => {
    if (!key || !build) return
    let current = true
    window.api.getEngineFacts(engine, build.path, build.exe)
      .then(facts => { if (current) setAnswer({ key, facts: { architectures: Array.isArray(facts?.architectures) ? facts.architectures : null } }) })
      .catch(() => { if (current) setAnswer({ key, facts: NOT_KNOWN }) })
    return () => { current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return key && answer?.key === key ? answer.facts : NOT_KNOWN
}
