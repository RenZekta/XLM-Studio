// Messaging between agents: the shapes the Settings page and the main process share.
// The wire formats (message ids, POST /ac, the git channel layout) are those of
// the agent-communication router, so its nodes and XLM Studio can talk.

export type WakeMode = 'auto' | 'mailbox'

export interface AgentSubscription { repo: string; kinds: string[]; filter?: string[]; branch?: string }

export interface AgentEntry {
  key: string
  label: string
  created: number
  // Put in the agent's context at registration, so its requests and session file can be recognised.
  marker: string
  wake: WakeMode
  harness?: string
  session?: string
  cwd?: string
  // Made while one-address-per-session was off: never merged into another.
  separate?: boolean
  // The Template its requests run on.
  template?: string
  watch?: string
  subscribe?: AgentSubscription[]
  shareWith?: string[]
  // A group forwards to its members and has no mailbox of its own.
  members?: string[]
}

export interface AgentRecord {
  id: string
  at: number
  from: string
  to: string | null
  subject: string
  // How it was routed, or why it was not.
  detail: string
  quarantined?: boolean
  body?: string
  thread?: string | null
}

export interface PeerNode { node: string; endpoint: string; address?: string }

export interface AgentMessagingSettings {
  enabled: boolean
  // Registering again from a session returns its address. Off only for testing.
  oneAddressPerSession: boolean
  // This machine's name in key@node addresses.
  node: string
  ownerAddress: string
  routerAgent: string
  tailnet: { listen: boolean; port: number; secret: string; peers: PeerNode[] }
  email: { inbox: string; apiKey: string }
  gitChannels: { name: string; remote: string }[]
  // Subscriptions leave out what these GitHub accounts did: the ones signed in here, and any listed.
  github: { ignoreLocal: boolean; ignore: string[] }
}

export interface AgentMessagingStatus {
  settings: AgentMessagingSettings
  agents: (AgentEntry & { unread: number; state: string; templateName: string | null })[]
  recent: AgentRecord[]
  listening: string | null
  // GitHub accounts signed in on this computer.
  localAccounts: string[]
  problems: string[]
}

// A row of the Board tab: a record without the subject and body.
export type AgentBoardEntry = Pick<AgentRecord, 'id' | 'at' | 'from' | 'to' | 'detail' | 'quarantined'>
