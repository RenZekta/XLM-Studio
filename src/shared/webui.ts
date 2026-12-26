// What Settings shows about the web UI. A browser signed in to it gets `remote` and the account name only.
export interface WebUiStatus {
  remote: boolean
  account: string
  enabled?: boolean
  port?: number
  running?: boolean
  error?: string | null
  devices?: number
  urls?: Array<{ url: string; label: string }>
  fingerprint?: string | null
}
