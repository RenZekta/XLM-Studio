import { gatewayPortFor, startGateway, type Gateway, type GatewayInfo } from './chatGateway'
import type { TrackRequest } from './reverseProxy'
import { llamaUiPort, stopLlamaUi } from './llamaUi'

// The gateways in use, one per engine port and purpose: `local` for this computer's chat window, `remote` for
// devices signed in to the web UI.

export interface ChatUiRequest {
  scope: 'local' | 'remote'
  // The Template's port, which names the gateway.
  enginePort: number
  // Where the engine listens, when the reverse proxy holds that port.
  targetPort?: number
  track?: TrackRequest
  // The llama-server whose built-in UI is shown; null serves the engine's own pages.
  llama: { exe: string; env: NodeJS.ProcessEnv | undefined } | null
  host: string
  info: () => GatewayInfo
  authorize?: Parameters<typeof startGateway>[0]['authorize']
  tls?: Parameters<typeof startGateway>[0]['tls']
}

const OFFSET = { local: 20000, remote: 30000 }

const gateways = new Map<string, { gateway: Gateway; key: string; enginePort: number; scope: string }>()
const pending = new Map<string, Promise<number | null>>()

export async function openGateway(r: ChatUiRequest): Promise<number | null> {
  const id = `${r.scope}:${r.enginePort}`
  const run = async (): Promise<number | null> => {
    const uiPort = r.llama ? await llamaUiPort(r.llama.exe, r.llama.env) : null
    if (r.llama && uiPort === null) return null
    const key = `${uiPort}|${r.host}|${r.targetPort ?? r.enginePort}`
    const open = gateways.get(id)
    if (open?.key === key) return open.gateway.port
    open?.gateway.close()
    const gateway = await startGateway({ enginePort: r.targetPort ?? r.enginePort, track: r.track, uiPort, host: r.host, info: r.info, authorize: r.authorize, tls: r.tls }, gatewayPortFor(r.enginePort, OFFSET[r.scope]))
    gateways.set(id, { gateway, key, enginePort: r.enginePort, scope: r.scope })
    return gateway.port
  }
  const busy = pending.get(id)
  const next = (busy ? busy.then(run, run) : run()).finally(() => { if (pending.get(id) === next) pending.delete(id) })
  pending.set(id, next)
  return next
}

export function isGatewayPort(port: number): boolean {
  return [...gateways.values()].some(g => g.gateway.port === port)
}

export function closeGateways(match: { enginePort?: number; scope?: 'local' | 'remote' } = {}): void {
  for (const [id, g] of gateways) {
    if (match.enginePort !== undefined && g.enginePort !== match.enginePort) continue
    if (match.scope !== undefined && g.scope !== match.scope) continue
    g.gateway.close()
    gateways.delete(id)
  }
  if (gateways.size === 0) stopLlamaUi()
}
