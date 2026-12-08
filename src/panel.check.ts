// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. `requests` stubs the worker's answer, so these scenarios draw real data without
// touching this machine's workspaces.
import { defineCheck } from 'orca/testing'
import type { Snapshot } from './protocol'

const busy: Snapshot = {
  focused: true,
  generatedAt: 0,
  workspace: {
    id: 'repo-1::/Users/demo/ltm_gateway',
    displayName: 'ltm_gateway',
    branch: 'daily-token-split',
    project: 'ltm_gateway',
    path: '/Users/demo/ltm_gateway'
  },
  agents: [
    {
      terminalId: 't1',
      title: 'Ship the thing',
      agent: 'opencode',
      state: 'working',
      stateStartedAt: Date.now() - 83_000,
      sessionId: '01jgh4s2nf3s',
      task: { title: 'Ship the thing' }
    }
  ],
  session: {
    sessionId: '01jgh4s2nf3s',
    agent: 'opencode',
    title: 'Ship the thing',
    messageCount: 42,
    totalTokens: 96_200,
    running: true,
    updatedAt: Date.now()
  },
  git: { changedFiles: 1 },
  sources: {
    skills: { total: 44, names: ['12ui-design', 'batch-implement', 'capture-issues', 'clerk-auth'] },
    mcp: { total: 2, names: ['portainer', 'playwright'] }
  },
  contextEstimate: { input: 150100, cacheRead: 20000, cacheWrite: 0, tokens: 170100 },
  contextWindow: 200_000
}

const idle: Snapshot = {
  focused: true,
  generatedAt: 0,
  workspace: {
    id: 'repo-2::/Users/demo/scratch',
    displayName: 'scratch',
    branch: '',
    project: null,
    path: '/Users/demo/scratch'
  },
  agents: [],
  session: null,
  git: null,
  sources: null,
  contextEstimate: null,
  contextWindow: 200_000
}

const unfocused: Snapshot = {
  focused: false,
  generatedAt: 0,
  workspace: null,
  agents: [],
  session: null,
  git: null,
  sources: null,
  contextEstimate: null,
  contextWindow: 200_000
}

export default defineCheck({
  loading: {},
  unfocused: { requests: { 'session.snapshot': unfocused } },
  idle: { requests: { 'session.snapshot': idle } },
  busy: { requests: { 'session.snapshot': busy } }
})