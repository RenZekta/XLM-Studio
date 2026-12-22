// Asks an installed engine what it can do (the card's `launch.probe`), by running its launcher with the
// probe's arguments and reading the JSON it prints. The Template editor uses the answer to tell, before a
// launch, that a model's architecture is not one this build runs, for the build the Template uses (a branch
// that adds an architecture says so itself, and no card has to list it).

import { spawn } from 'child_process'
import { statSync } from 'fs'
import { dirname } from 'path'
import { parseProbeOutput, type CardProbe } from '../shared/engineCard'

export interface EngineFacts { architectures: string[] | null }

const NOT_KNOWN: EngineFacts = { architectures: null }
const MAX_OUTPUT = 8 * 1024 * 1024
const TIMEOUT_MS = 15000

// One run of the probe: the output, or null when the program did not run, did not finish or said too much.
function runProbe(exe: string, args: string[], env: NodeJS.ProcessEnv | undefined): Promise<string | null> {
  return new Promise(resolve => {
    let out = ''
    let settled = false
    const done = (v: string | null): void => { if (!settled) { settled = true; resolve(v) } }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'ignore'], cwd: dirname(exe), env: env ?? process.env, windowsHide: true, timeout: TIMEOUT_MS })
    } catch { return done(null) }
    child.stdout?.on('data', d => {
      out += d.toString()
      if (out.length > MAX_OUTPUT) { child.kill(); done(null) }
    })
    child.on('error', () => done(null))
    child.on('close', code => done(code === 0 ? out : null))
  })
}

// An answer is kept for as long as the file stays as it is (an update or a rebuild changes its time or size); a
// run that failed is not kept, so the next look asks again. A build that ran and has no list is kept: it will not grow one.
const answers = new Map<string, Promise<EngineFacts | null>>()

export function probeEngine(exe: string, probe: CardProbe, env?: NodeJS.ProcessEnv): Promise<EngineFacts> {
  let key: string
  try {
    const st = statSync(exe)
    key = `${exe}|${st.mtimeMs}|${st.size}|${probe.argv.join(' ')}|${probe.architectures ?? ''}`
  } catch { return Promise.resolve(NOT_KNOWN) }
  let job = answers.get(key)
  if (!job) {
    job = runProbe(exe, probe.argv, env).then(out => (out === null ? null : parseProbeOutput(out, probe)))
    answers.set(key, job)
    void job.then(r => { if (r === null) answers.delete(key) })
  }
  return job.then(r => r ?? NOT_KNOWN)
}

export function forgetEngineProbes(): void {
  answers.clear()
}
