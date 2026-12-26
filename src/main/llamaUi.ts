import { spawn, type ChildProcess } from 'child_process'
import http from 'http'
import { dirname } from 'path'
import { freePort } from './chatGateway'

// llama.cpp's web UI is built into llama-server. One started without a model serves it and loads nothing.

let server: { proc: ChildProcess; port: number; exe: string } | null = null
let starting: Promise<number | null> | null = null

function answers(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', headers: { 'accept-encoding': 'gzip' }, timeout: 1000 }, res => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(false))
  })
}

async function launch(exe: string, env: NodeJS.ProcessEnv | undefined): Promise<number | null> {
  const port = await freePort(0, '127.0.0.1')
  const proc = spawn(exe, ['--host', '127.0.0.1', '--port', String(port), '--no-models-autoload'], {
    cwd: dirname(exe), env, stdio: 'ignore', windowsHide: true
  })
  let gone = false
  const ended = () => { gone = true; if (server?.proc === proc) server = null }
  proc.on('exit', ended)
  proc.on('error', ended)
  const deadline = Date.now() + 20_000
  while (!gone && Date.now() < deadline) {
    if (await answers(port)) {
      server = { proc, port, exe }
      return port
    }
    await new Promise(r => setTimeout(r, 250))
  }
  proc.kill()
  return null
}

// Null when the build cannot serve its UI this way (too old, or built without it).
export function llamaUiPort(exe: string, env: NodeJS.ProcessEnv | undefined): Promise<number | null> {
  if (server) return Promise.resolve(server.port)
  starting ??= launch(exe, env).finally(() => { starting = null })
  return starting
}

export function stopLlamaUi(): void {
  server?.proc.kill()
  server = null
}
