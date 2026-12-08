// Runs the panel module over a mock host with the worker's answer stubbed.
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import type { Snapshot } from './protocol'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const unfocused: Snapshot = {
  focused: false,
  generatedAt: 0,
  workspace: null,
  agents: [],
  session: null,
  git: null,
  sources: null,
  contextEstimate: null,
  contextWindow: 200000
}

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
      sessionId: '01jgh4s2nf3s'
    }
  ],
  session: {
    sessionId: '01jgh4s2nf3s',
    agent: 'opencode',
    title: 'Ship the thing',
    messageCount: 42,
    totalTokens: 96200,
    running: true,
    updatedAt: Date.now()
  },
  git: { changedFiles: 1 },
  sources: {
    skills: { total: 44, names: ['12ui-design'] },
    mcp: { total: 2, names: ['portainer'] }
  },
  contextEstimate: { input: 150100, cacheRead: 20000, cacheWrite: 0, tokens: 170100 },
  contextWindow: 200000
}

function panelWith(answer: Snapshot): Promise<TestPanel> {
  return mount(panelModule, {
    host: mockHost({ requests: { 'session.snapshot': answer } })
  })
}

test('draws the empty state when no workspace is focused', async () => {
  panel = await panelWith(unfocused)
  assert.ok(panel.find({ text: /No workspace focused/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('draws the session, context, project and source rows', async () => {
  panel = await panelWith(busy)
  assert.ok(panel.find({ text: /opencode · Ship the thing/ }))
  assert.ok(panel.find({ text: /working/ }))
  // The last response's usage: 170.1k of the 200k window; cache hit 20000 / 170100.
  assert.ok(panel.find({ text: /170\.1k \/ 200k/ }))
  assert.ok(panel.find({ text: /11\.8%/ }))
  assert.ok(panel.find({ text: /ltm_gateway/ }))
  assert.ok(panel.find({ text: /daily-token-split/ }))
  assert.ok(panel.find({ text: /1 file changed/ }))
  assert.ok(panel.find({ text: /96\.2k/ }))
  assert.ok(panel.find({ text: /44 skills · 2 MCP/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('draws the idle workspace without session rows', async () => {
  const idle: Snapshot = {
    ...unfocused,
    focused: true,
    workspace: {
      id: 'repo-2::/Users/demo/scratch',
      displayName: 'scratch',
      branch: '',
      project: null,
      path: '/Users/demo/scratch'
    }
  }
  panel = await panelWith(idle)
  assert.ok(panel.find({ text: /No agent is running/ }))
  assert.ok(panel.find({ text: /not a Git repo/ }))
  assert.ok(panel.find({ text: /No agent session history yet/ }))
  assert.ok(panel.find({ text: /No session yet, so context use is unknown/ }))
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})