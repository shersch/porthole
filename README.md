# Porthole — Session Insights for Orca

An Orca sidebar plugin that shows, for the workspace you are focused on, the kind of session
overview other IDEs surface in a sidebar: context use, project and branch, Git changes, token
usage, and the skills and MCP servers configured on your machine.

The panel is a components panel (`src/panel.tsx`) answered by a trusted worker (`src/worker.ts`)
over one request, `session.snapshot` (contract in `src/protocol.ts`).

## What it shows

| Section | Rows | Where the data comes from |
| --- | --- | --- |
| Session | agent kind and title, state badge with a ticking duration, task, session id | `agents.list` + `agent.status.changed` |
| Context | context use % with a progress bar, prompt cache | estimated (see below) |
| Project | project or workspace name, branch, files changed | `workspace.readContext`, `workspace.list`, `git status` |
| Usage | tokens, messages, context window | `agent.listSessions` |
| Context sources | skills and MCP server counts, with collapsible name lists | local config scan |

While an agent is working, token counts move without an event, so the panel refreshes on a slow
tick; every state change and workspace switch refreshes it immediately.

## Estimates and gaps (read this)

Orca's plugin API does not expose everything an agent harness knows about its own session:

- **Context** is estimated from the agent's own session store: the token usage reported by its
  last completed response (`input` plus cache reads and writes — everything the model saw),
  which is what Orca's chat popover calls "estimated from the last response". The denominator
  is derived the same way the chat knows it: the model's `limit.context` in the provider config
  (`~/.config/opencode/opencode.json`) or the shared model catalog, with the `contextWindowTokens`
  setting as an override (0 = derive) and 200000 as a last-resort default. The store is read
  read-only through Node's built-in SQLite; agents whose store is not OpenCode's get "—"
  instead of a guess.
- **Prompt cache** is the cache-hit share of that same last response (cache reads over total
  tokens), when the store is readable; otherwise "not exposed by Orca".
- **MCP "connected" state** is not available either; the panel counts servers *configured* on
  this machine instead.
- **Skills and MCP counts** are a best-effort scan of the usual locations (project and home
  `.claude/skills`, `.agents/skills`, OpenCode skill dirs; `.mcp.json`, `~/.claude.json`,
  `~/.codex/config.toml`, OpenCode config). They can miss unusual layouts. Turn the scan off with
  the `scanContextSources` setting.
- **Git changes and scans** only run for workspaces on this machine (`hostId` `local` or null);
  the worker runs on the Orca host and cannot read remote paths.
- **Token counts for a running session** are written by the agent's own history store, which can
  read zero mid-turn (and can reset when the session is compacted). The worker therefore keeps a
  high-water count per session and shows "—" before the first non-zero read; the count is memory
  only, so it refills after a worker restart.

The worker degrades gracefully: a denied capability, a missing method, or a failing `git` call
becomes a missing row, never a broken panel.

## Capabilities and approval

The plugin is a `trusted-worker`: it runs its own code in a separate Node.js process with your
user account's access to that machine, and asks for:

- `workspace:read` — the focused workspace, its branch and path, and workspace change events
- `agent:read` — the agents in the focused workspace and their status changes
- `history:read` — session token and message counts from agent session history
- `settings:own` — its two settings

Approving binds the grant to exactly these files and this access; later edits in the development
folder run without asking again, but new access needs a new approval.

## Settings

- `contextWindowTokens` (default 0 = derive): the context window denominator; 0 derives it from
  the agent's model config or catalog.
- `scanContextSources` (default on): count skills and MCP servers from local config.

## Development

No build step: Orca transpiles the TypeScript when it loads.

```sh
tsc -p .                                            # type-check (transpiling never checks)
orca plugin test . --json                           # unit tests (panel + worker)
orca plugin check . --json                          # render every scenario in src/panel.check.ts
orca plugin validate . --json                       # manifest + host method check
orca plugin dev watch . --check --shot .orca/shots  # live reload with panel screenshots
orca plugin open local.porthole --panel session     # show the panel in the sidebar
```

Scenarios in `src/panel.check.ts` (`loading`, `unfocused`, `idle`, `busy`) stub the worker's
answer, so check draws real layouts without touching your workspaces.