// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  Badge,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  List,
  ListItem,
  Progress,
  RelativeTime,
  Row,
  Separator,
  Spinner,
  Stack,
  Text,
  atom,
  on,
  plugin,
  read,
  set,
  type OrcaNode,
  type PanelContext
} from 'orca'
import type { AgentRow, Snapshot } from './protocol'

/** What the worker last reported; null until it answers. */
const snapshot = atom<Snapshot | null>(null)
/** The last failure, shown with a retry instead of a blank panel. */
const failure = atom<string | null>(null)

/** While an agent works, token counts move without an event, so refresh on a slow tick. */
const WORKING_REFRESH_MS = 5000
let tickTimer: ReturnType<typeof setInterval> | undefined
let lastRequestAt = 0

function stateTone(state: AgentRow['state']): 'accent' | 'warning' | 'success' {
  if (state === 'working') return 'accent'
  if (state === 'done') return 'success'
  return 'warning' // blocked and waiting both mean the agent needs a person
}

function formatTokens(value: number): string {
  if (value < 1000) return String(value)
  if (value < 1_000_000) {
    // Trim the unit-less number first: a trailing k or M would defeat the regex.
    return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`
  }
  return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

function agentLabel(agent: AgentRow): string {
  const kind = agent.agent ?? 'agent'
  return agent.title ? `${kind} · ${agent.title}` : kind
}

async function refresh(force = false): Promise<void> {
  const now = Date.now()
  if (!force && now - lastRequestAt < 400) return
  lastRequestAt = now
  try {
    const answer = await plugin.request('session.snapshot', { force })
    set(snapshot, answer)
    set(failure, null)
    const working = answer.agents.some((agent) => agent.state === 'working')
    if (working && tickTimer === undefined) {
      tickTimer = setInterval(() => void refresh(true), WORKING_REFRESH_MS)
    } else if (!working && tickTimer !== undefined) {
      clearInterval(tickTimer)
      tickTimer = undefined
    }
  } catch (error) {
    set(failure, error instanceof Error ? error.message : String(error))
  }
}

/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): void {
  // Module state survives between panel runs in the same process (tests, check scenarios), so
  // start each run unthrottled and with no timer from a previous one.
  clearInterval(tickTimer)
  tickTimer = undefined
  lastRequestAt = 0
  ctx.subscriptions.push(
    // Fires with the current context as you subscribe, then when focus or terminals change.
    on('workspace.changed', () => void refresh(true)),
    on('agent.status.changed', () => void refresh()),
    { dispose: () => clearInterval(tickTimer) }
  )
  void refresh()
}

function SectionHeader({ title, value }: { title: string; value?: string | null }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Text weight="semibold" size="sm">
        {title}
      </Text>
      {value ? (
        <Text muted size="sm" truncate>
          {value}
        </Text>
      ) : null}
    </Row>
  )
}

function Value({ children }: { children: string }) {
  return (
    <Text size="sm" truncate>
      {children}
    </Text>
  )
}

function InfoRow({ label, children }: { label: string; children: OrcaNode }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Text muted size="sm" truncate>
        {label}
      </Text>
      {children}
    </Row>
  )
}

export default function Panel() {
  const snap = read(snapshot)
  const failed = read(failure)

  if (failed !== null) {
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={3}>Session Insights</Heading>
          <IconButton
            icon="refresh"
            label="Retry"
            onPress={() => void refresh(true)}
          />
        </Row>
        <Text tone="danger" size="sm">
          {failed}
        </Text>
      </Stack>
    )
  }

  if (snap === null) {
    return (
      <Stack gap="md">
        <Heading level={3}>Session Insights</Heading>
        <Spinner label="Loading session" />
      </Stack>
    )
  }

  if (!snap.focused || snap.workspace === null) {
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={3}>Session Insights</Heading>
          <IconButton
            icon="refresh"
            label="Refresh"
            onPress={() => void refresh(true)}
          />
        </Row>
        <EmptyState
          icon="folder"
          title="No workspace focused"
          description="Open a workspace in Orca to see its session, context and project details."
        />
      </Stack>
    )
  }

  const workspace = snap.workspace
  const primary =
    snap.agents.find((agent) => agent.state === 'working') ?? snap.agents[0] ?? null
  const extraAgents = Math.max(0, snap.agents.length - 1)
  const session = snap.session
  const projectName = workspace.project ?? workspace.displayName
  // A running session's history record can report zero tokens mid-turn; show "—" for that
  // instead of a misleading 0%.
  const hasTokens = session !== null && session.totalTokens > 0
  // The context estimate is the agent's last completed response's token usage, read from its
  // own session store; everything the model saw is input plus cache reads and writes.
  const estimate = snap.contextEstimate
  const contextTokens = estimate ? estimate.tokens : null
  const cachePercent =
    estimate && estimate.tokens > 0
      ? (estimate.cacheRead / estimate.tokens) * 100
      : null
  const changedLabel =
    snap.git === null
      ? null
      : snap.git.changedFiles === 1
        ? '1 file changed'
        : `${snap.git.changedFiles} files changed`

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={3}>Session Insights</Heading>
        <IconButton icon="refresh" label="Refresh" onPress={() => void refresh(true)} />
      </Row>

      <Separator />
      <SectionHeader title="Session" value={primary ? undefined : 'no agent'} />
      {primary ? (
        <Stack gap="xs">
          <InfoRow label="Agent">
            <Value>{agentLabel(primary)}</Value>
          </InfoRow>
          <InfoRow label="State">
            <Row gap="xs" align="center">
              <Badge tone={stateTone(primary.state)}>{primary.state}</Badge>
              <RelativeTime at={primary.stateStartedAt} format="duration" muted />
            </Row>
          </InfoRow>
          {primary.task ? (
            <InfoRow label="Task">
              <Value>{primary.task.title}</Value>
            </InfoRow>
          ) : null}
          {extraAgents > 0 ? (
            <InfoRow label="Also">
              <Value>{`+${extraAgents} more`}</Value>
            </InfoRow>
          ) : null}
          <InfoRow label="Session">
            <Value>{session ? `${session.sessionId.slice(0, 12)}…` : '—'}</Value>
          </InfoRow>
        </Stack>
      ) : (
        <Text muted size="sm">
          No agent is running in this workspace.
        </Text>
      )}

      <Separator />
      {estimate && contextTokens !== null ? (
        <>
          <SectionHeader
            title="Context (est.)"
            value={`${formatTokens(contextTokens)} / ${formatTokens(snap.contextWindow)}`}
          />
          <Progress
            label="Context"
            labelHidden
            value={Math.min(100, (contextTokens / Math.max(1, snap.contextWindow)) * 100)}
          />
          <Text muted size="xs">
            Estimated from the last response in the agent's session store.
          </Text>
        </>
      ) : (
        <>
          <SectionHeader title="Context (est.)" value="—" />
          <Text muted size="sm">
            {session
              ? 'No per-response context estimate yet for this session.'
              : 'No session yet, so context use is unknown.'}
          </Text>
        </>
      )}
      <InfoRow label="Prompt cache">
        <Value>
          {cachePercent === null ? 'not exposed by Orca' : `${cachePercent.toFixed(1)}%`}
        </Value>
      </InfoRow>

      <Separator />
      <SectionHeader title="Project" value={projectName} />
      <InfoRow label="Branch">
        <Value>{workspace.branch || '—'}</Value>
      </InfoRow>
      {changedLabel !== null ? (
        <InfoRow label="Changes">
          <Value>{changedLabel}</Value>
        </InfoRow>
      ) : workspace.path ? (
        <InfoRow label="Changes">
          <Value>not a Git repo</Value>
        </InfoRow>
      ) : null}

      <Separator />
      <SectionHeader
        title="Usage"
        value={session ? (session.running ? 'live' : 'last session') : undefined}
      />
      {session ? (
        <Stack gap="xs">
          <InfoRow label="Tokens">
            <Value>{hasTokens ? formatTokens(session.totalTokens) : '—'}</Value>
          </InfoRow>
          <InfoRow label="Messages">
            <Value>{String(session.messageCount)}</Value>
          </InfoRow>
          <InfoRow label="Context window">
            <Value>{formatTokens(snap.contextWindow)}</Value>
          </InfoRow>
        </Stack>
      ) : (
        <Text muted size="sm">
          No agent session history yet for this workspace.
        </Text>
      )}

      {snap.sources ? (
        <>
          <Separator />
          <SectionHeader
            title="Context sources"
            value={`${snap.sources.skills.total} skills · ${snap.sources.mcp.total} MCP`}
          />
          <InfoRow label="Skills">
            <Value>{String(snap.sources.skills.total)}</Value>
          </InfoRow>
          {snap.sources.skills.names.length > 0 ? (
            <Collapsible title="Skill names" defaultOpen={false}>
              <List>
                {snap.sources.skills.names.map((name) => (
                  <ListItem key={name} title={name} />
                ))}
              </List>
            </Collapsible>
          ) : null}
          <InfoRow label="MCP servers">
            <Value>{String(snap.sources.mcp.total)}</Value>
          </InfoRow>
          {snap.sources.mcp.names.length > 0 ? (
            <Collapsible title="MCP server names" defaultOpen={false}>
              <List>
                {snap.sources.mcp.names.map((name) => (
                  <ListItem key={name} title={name} icon="plug" />
                ))}
              </List>
            </Collapsible>
          ) : null}
        </>
      ) : null}

      <Text muted size="xs">
        Context and prompt-cache estimates come from the last response's token usage in the
        agent's session store; the window denominator is derived from the agent's model config
        or catalog, or the context window setting. Orca does not expose MCP connection state;
        skills and MCP counts are what is configured on this machine.
      </Text>
    </Stack>
  )
}