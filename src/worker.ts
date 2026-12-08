// The plugin's worker: builds one snapshot of the focused workspace for the panel.
//
// It reads the host APIs the manifest declares (workspace:read, agent:read, history:read and
// settings:own). Because a trusted worker runs as Node on the Orca host, it also shells out to
// `git status` and reads local config files to count changed files, skills and MCP servers.
// Everything outside the host APIs is best effort: a failure degrades to a missing row, never
// an error the panel cannot draw.
import { execFile } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  AgentRow,
  ContextEstimate,
  LastResponse,
  ResponseModel,
  SessionRow,
  Snapshot
} from './protocol'

/** How long one snapshot is reused, so event bursts do not rebuild it. */
const SNAPSHOT_TTL_MS = 1500

/** How many names the panel may list per source before the rest is folded away. */
const MAX_NAMES = 30

let cached: { at: number; value: Snapshot } | null = null

/** Last non-zero token count per session: a running session's history record can read zero
 *  between writes, so remember what it last reported and reuse that. */
const lastKnownTokens = new Map<string, number>()

/** Files with local changes (staged, unstaged or untracked), or null when not a Git repo. */
function gitChangedFiles(path: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', path, 'status', '--porcelain'],
      { timeout: 4000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve(null)
        resolve(
          stdout
            .split('\n')
            .filter((line) => line.trim() !== '').length
        )
      }
    )
  })
}

/** Skill directories under the usual project and home locations, first location wins per name. */
async function scanSkills(repoPath: string | null): Promise<{ total: number; names: string[] }> {
  const home = homedir()
  const roots = [
    ...(repoPath
      ? [join(repoPath, '.claude', 'skills'), join(repoPath, '.agents', 'skills')]
      : []),
    join(home, '.claude', 'skills'),
    join(home, '.agents', 'skills'),
    join(home, '.config', 'opencode', 'skills'),
    join(home, '.config', 'opencode', 'skill')
  ]
  const names: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue // absent or unreadable
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || seen.has(entry.name)) continue
      seen.add(entry.name)
      names.push(entry.name)
    }
  }
  return { total: names.length, names: names.slice(0, MAX_NAMES) }
}

/** OpenCode keeps chat sessions in a SQLite store; assistant messages carry the token usage
 *  the model's own responses reported, which is what a context estimate is built from. */
function openCodeDbPath(): string {
  return join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
}

/** Parse `session_message.data` rows (newest first) for the newest one with token usage. */
export function lastResponse(datas: readonly string[]): LastResponse | null {
  for (const data of datas) {
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      continue
    }
    const message = parsed as { tokens?: unknown; model?: unknown } | null
    const tokens = message?.tokens
    if (!tokens || typeof tokens !== 'object') continue
    const usage = tokens as { input?: unknown; cache?: unknown }
    if (typeof usage.input !== 'number') continue
    const cache =
      usage.cache && typeof usage.cache === 'object'
        ? (usage.cache as { read?: unknown; write?: unknown })
        : {}
    const cacheRead = typeof cache.read === 'number' ? cache.read : 0
    const cacheWrite = typeof cache.write === 'number' ? cache.write : 0
    const rawModel = message.model
    const model =
      rawModel && typeof rawModel === 'object'
        ? (rawModel as { id?: unknown; providerID?: unknown })
        : null
    const responseModel =
      model && typeof model.id === 'string' && typeof model.providerID === 'string'
        ? { id: model.id, providerID: model.providerID }
        : null
    // Everything the model saw on that response: uncached input, cache reads, cache writes.
    return {
      model: responseModel,
      usage: {
        input: usage.input,
        cacheRead,
        cacheWrite,
        tokens: usage.input + cacheRead + cacheWrite
      }
    }
  }
  return null
}

/** Read-only query against OpenCode's store; null when it is missing or unusable. */
async function withStore<T>(
  query: (handle: { all(sql: string): Record<string, unknown>[] }) => T
): Promise<T | null> {
  let info
  try {
    info = await stat(openCodeDbPath())
  } catch {
    return null // no store on this machine
  }
  if (!info.isFile()) return null
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const handle = new DatabaseSync(openCodeDbPath(), { readOnly: true })
    try {
      return query({
        all: (sql) => handle.prepare(sql).all() as Record<string, unknown>[]
      })
    } finally {
      handle.close()
    }
  } catch {
    // No usable SQLite in this Node, or the store is locked.
    return null
  }
}

/** The `data` rows of a session's newest assistant messages, newest first, read-only. */
async function assistantMessageRows(sessionId: string): Promise<string[]> {
  // Session ids are opaque but never carry quotes; the shape check keeps the SQL inert.
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) return []
  const rows = await withStore(({ all }) =>
    all(
      `SELECT data FROM session_message WHERE session_id = '${sessionId}' ` +
        `AND type = 'assistant' ORDER BY seq DESC LIMIT 30`
    )
  )
  if (!rows) return []
  return rows
    .map((row) => (typeof row.data === 'string' ? row.data : ''))
    .filter((data) => data !== '')
}

/** The context limit a provider config declares for one of its models, if any. This is the
 *  same declaration the agent runtime reads, so custom providers work too. */
export function limitFromProviderConfig(
  config: unknown,
  model: ResponseModel
): number | null {
  const provider =
    config && typeof config === 'object'
      ? (config as { provider?: Record<string, unknown> }).provider
      : undefined
  const entry =
    provider && typeof provider === 'object' ? provider[model.providerID] : undefined
  const models =
    entry && typeof entry === 'object'
      ? (entry as { models?: Record<string, unknown> }).models
      : undefined
  const modelEntry =
    models && typeof models === 'object' ? models[model.id] : undefined
  return contextLimitOf(modelEntry)
}

/** The context limit the shared model catalog carries for one model, if any. */
export function limitFromCatalogBody(body: unknown, model: ResponseModel): number | null {
  const provider =
    body && typeof body === 'object' ? (body as Record<string, unknown>)[model.providerID] : undefined
  const models =
    provider && typeof provider === 'object'
      ? (provider as { models?: Record<string, unknown> }).models
      : undefined
  const modelEntry =
    models && typeof models === 'object' ? models[model.id] : undefined
  return contextLimitOf(modelEntry)
}

function contextLimitOf(modelEntry: unknown): number | null {
  const limit =
    modelEntry && typeof modelEntry === 'object'
      ? (modelEntry as { limit?: Record<string, unknown> }).limit
      : undefined
  const context = limit && typeof limit === 'object' ? limit.context : undefined
  return typeof context === 'number' && context > 0 ? context : null
}

/** The catalog's provider table, cached: it is megabytes and changes rarely. */
const CATALOG_KEYS = ['models-dev:v4:catalog', 'models:v4:catalog']
const CATALOG_TTL_MS = 10 * 60 * 1000
let catalogCache: { at: number; body: unknown } | null = null

async function catalogBody(): Promise<unknown> {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.body
  const rows = await withStore(({ all }) => {
    for (const key of CATALOG_KEYS) {
      const found = all(`SELECT value FROM kv WHERE key = '${key}' LIMIT 1`)
      if (found.length > 0 && typeof found[0].value === 'string') return found
    }
    return []
  })
  for (const row of rows ?? []) {
    let outer: unknown
    try {
      outer = JSON.parse(row.value as string)
    } catch {
      continue
    }
    const bodyText = (outer as { body?: unknown })?.body
    if (typeof bodyText !== 'string') continue
    try {
      const body = JSON.parse(bodyText)
      catalogCache = { at: Date.now(), body }
      return body
    } catch {
      continue
    }
  }
  return null
}

/** Derive the model's context window: the provider config first, the shared catalog second. */
async function deriveContextWindow(model: ResponseModel): Promise<number | null> {
  try {
    const config = JSON.parse(
      await readFile(join(homedir(), '.config', 'opencode', 'opencode.json'), 'utf8')
    )
    const fromConfig = limitFromProviderConfig(config, model)
    if (fromConfig !== null) return fromConfig
  } catch {
    // absent or invalid
  }
  const body = await catalogBody()
  if (body !== null) return limitFromCatalogBody(body, model)
  return null
}

/** MCP servers configured in the usual Claude, Codex and OpenCode config files. */
async function scanMcp(repoPath: string | null): Promise<{ total: number; names: string[] }> {
  const home = homedir()
  const names = new Set<string>()
  const addAll = (record: unknown): void => {
    if (record && typeof record === 'object') {
      for (const key of Object.keys(record as Record<string, unknown>)) names.add(key)
    }
  }
  if (repoPath) {
    try {
      addAll(JSON.parse(await readFile(join(repoPath, '.mcp.json'), 'utf8')).mcpServers)
    } catch {
      // absent or invalid
    }
  }
  try {
    const claude = JSON.parse(await readFile(join(home, '.claude.json'), 'utf8'))
    addAll(claude.mcpServers)
    if (repoPath) addAll(claude.projects?.[repoPath]?.mcpServers)
  } catch {
    // absent
  }
  try {
    const toml = await readFile(join(home, '.codex', 'config.toml'), 'utf8')
    for (const match of toml.matchAll(/^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\s*\]/gm)) {
      names.add(match[1])
    }
  } catch {
    // absent
  }
  for (const file of [
    join(home, '.config', 'opencode', 'opencode.json'),
    join(home, '.config', 'opencode', 'opencode.jsonc')
  ]) {
    try {
      addAll(JSON.parse(await readFile(file, 'utf8')).mcp)
    } catch {
      // absent
    }
  }
  const list = [...names]
  return { total: list.length, names: list.slice(0, MAX_NAMES) }
}

async function buildSnapshot(
  orca: OrcaWorkerApi,
  settingWindow: number,
  scan: boolean
): Promise<Snapshot> {
  const context = await orca.host.call('workspace.readContext')
  if (!context) {
    return {
      focused: false,
      generatedAt: Date.now(),
      workspace: null,
      agents: [],
      session: null,
      git: null,
      sources: null,
      contextEstimate: null,
      contextWindow: settingWindow > 0 ? settingWindow : 200000
    }
  }
  const workspaceId = context.workspaceId

  // The workspace row carries the path and project name that readContext does not.
  let path: string | undefined
  let hostId: string | null = null
  let project: string | null = null
  try {
    const list = await orca.host.call('workspace.list')
    const row = list.workspaces.find((candidate) => candidate.id === workspaceId)
    if (row) {
      path = row.path
      hostId = row.hostId
      project = row.project ?? null
    }
  } catch {
    // best effort
  }

  // No workspaceId: agents.list answers for the focused workspace, the one we are reporting on.
  let agents: AgentRow[] = []
  try {
    agents = (await orca.host.call('agents.list')).agents
  } catch {
    // agent:read denied or the service is not up yet
  }

  let session: SessionRow | null = null
  if (orca.host.has('agent.listSessions')) {
    try {
      const { sessions } = await orca.host.call('agent.listSessions', workspaceId
        ? { workspaceId, limit: 10 }
        : { limit: 10 })
      // Prefer the session an agent of this workspace actually runs, then any running one,
      // then the most recent.
      const agentSessionIds = new Set(
        agents.map((agent) => agent.sessionId).filter((id): id is string => Boolean(id))
      )
      const running = sessions.filter((entry) => entry.running)
      const picked =
        running.find((entry) => agentSessionIds.has(entry.sessionId)) ?? running[0] ?? sessions[0]
      if (picked) {
        if (picked.totalTokens > 0) {
          // High-water: cumulative use does not really fall, and a running session's record
          // reads zero mid-turn until the agent flushes its next boundary.
          const known = lastKnownTokens.get(picked.sessionId) ?? 0
          lastKnownTokens.set(picked.sessionId, Math.max(known, picked.totalTokens))
        }
        session = {
          sessionId: picked.sessionId,
          agent: picked.agent,
          title: picked.title,
          messageCount: picked.messageCount,
          totalTokens:
            picked.totalTokens > 0
              ? picked.totalTokens
              : lastKnownTokens.get(picked.sessionId) ?? 0,
          running: picked.running,
          updatedAt: picked.updatedAt
        }
      }
    } catch {
      // history:read denied or unavailable
    }
  }

  // Only on this machine: the worker runs on the Orca host, so remote paths are not readable.
  let git: Snapshot['git'] = null
  if (path && (hostId === null || hostId === 'local')) {
    const changedFiles = await gitChangedFiles(path)
    if (changedFiles !== null) git = { changedFiles }
  }

  let sources: Snapshot['sources'] = null
  if (scan) {
    sources = {
      skills: await scanSkills(path ?? null),
      mcp: await scanMcp(path ?? null)
    }
  }

  // The context estimate comes from the agent's own session store: the token usage its last
  // completed response reported, and the model it ran on. Agents whose store is not OpenCode's
  // simply get no estimate.
  let contextEstimate: ContextEstimate | null = null
  let last: LastResponse | null = null
  const estimateSessionId =
    session?.sessionId ??
    agents.find((agent) => agent.sessionId)?.sessionId ??
    null
  if (estimateSessionId) {
    last = lastResponse(await assistantMessageRows(estimateSessionId))
    if (last) contextEstimate = last.usage
  }

  // The window denominator: an explicit setting wins; otherwise derive it from the agent's
  // model config or catalog, and fall back to a conventional default.
  let contextWindow = settingWindow
  if (contextWindow <= 0) {
    contextWindow = last?.model
      ? (await deriveContextWindow(last.model)) ?? 200000
      : 200000
  }

  return {
    focused: true,
    generatedAt: Date.now(),
    workspace: {
      id: workspaceId,
      displayName: context.displayName,
      branch: context.branch,
      project,
      path
    },
    agents,
    session,
    git,
    sources,
    contextEstimate,
    contextWindow
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('session.snapshot', async (input) => {
    const force = input?.force === true
    if (!force && cached && Date.now() - cached.at < SNAPSHOT_TTL_MS) return cached.value
    const settings = await orca.settings.get()
    const settingWindow =
      typeof settings.contextWindowTokens === 'number' ? settings.contextWindowTokens : 0
    const scan = settings.scanContextSources !== false
    const value = await buildSnapshot(orca, settingWindow, scan)
    cached = { at: Date.now(), value }
    return value
  })
}