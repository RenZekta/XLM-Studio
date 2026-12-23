// Where a measurement was taken, stored with monitoring sessions and benchmark runs.
export interface RunOn {
  os: string
  host: string
  engine: string
  // The install that ran, as its path inside the engines folder.
  build: string
}

export function runOnLabel(r: RunOn | undefined): string {
  return r ? [r.os, r.host, r.engine, r.build].filter(Boolean).join(' · ') : ''
}
