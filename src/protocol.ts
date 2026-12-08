// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** One agent terminal in the focused workspace, from the `agents.list` host method. */
export interface AgentRow {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  stateStartedAt: number
  sessionId?: string | null
  task?: { title: string } | null
}

/** The session the panel reports on, from the `agent.listSessions` host method. */
export interface SessionRow {
  sessionId: string
  agent: string
  title: string
  messageCount: number
  totalTokens: number
  running: boolean
  updatedAt: number
}

/** Skills and MCP servers configured on this machine, counted best effort. */
export interface SourceScan {
  skills: { total: number; names: string[] }
  mcp: { total: number; names: string[] }
}

/** Token usage of the agent's last completed response, from its own session store. The
 *  context fill is everything the model saw: input plus cache reads and writes. */
export interface ContextEstimate {
  input: number
  cacheRead: number
  cacheWrite: number
  tokens: number
}

/** The model the last response ran on, as its message records it. */
export interface ResponseModel {
  id: string
  providerID: string
}

/** The agent's last completed response: which model ran it and what it cost in tokens. */
export interface LastResponse {
  model: ResponseModel | null
  usage: ContextEstimate
}

/** Everything the panel draws, built by the worker in one answer. */
export interface Snapshot {
  /** False when no workspace is focused; the panel then draws its empty state. */
  focused: boolean
  generatedAt: number
  workspace: {
    id?: string
    displayName: string
    branch: string
    /** The repository or folder the workspace belongs to, when Orca records one. */
    project?: string | null
    /** Local path of the workspace, when the host lists one. */
    path?: string
  } | null
  agents: AgentRow[]
  /** The running session of the focused workspace, or its most recent one. */
  session: SessionRow | null
  /** Files with local changes, or null when the path is not a readable Git repo. */
  git: { changedFiles: number } | null
  /** Null when the scan setting is off or the scan failed. */
  sources: SourceScan | null
  /** The last response's context estimate, when the agent's session store is readable. */
  contextEstimate: ContextEstimate | null
  /** The configured context window the context estimate divides by. */
  contextWindow: number
}

declare module 'orca' {
  interface PluginRequests {
    /** The full snapshot; `force` skips the worker's short-lived cache. */
    'session.snapshot': { input: { force?: boolean }; output: Snapshot }
  }
}