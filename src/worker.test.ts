// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('parses the newest assistant message with token usage, skipping streaming ones', () => {
  const streaming = JSON.stringify({ time: {}, model: { id: 'm' }, content: [] })
  const done = JSON.stringify({
    model: { id: 'qwen4-35b-a3b', providerID: 'custom' },
    tokens: { input: 177464, output: 227, reasoning: 61, cache: { read: 0, write: 0 } }
  })
  const cached = JSON.stringify({ tokens: { input: 100, cache: { read: 50, write: 20 } } })
  assert.deepEqual(main.lastResponse([streaming, done, cached]), {
    model: { id: 'qwen4-35b-a3b', providerID: 'custom' },
    usage: { input: 177464, cacheRead: 0, cacheWrite: 0, tokens: 177464 }
  })
  assert.deepEqual(main.lastResponse([streaming, cached]), {
    model: null,
    usage: { input: 100, cacheRead: 50, cacheWrite: 20, tokens: 170 }
  })
  assert.equal(main.lastResponse([streaming, 'not json']), null)
})

test('derives the context window from provider config and catalog shapes', () => {
  const model = { id: 'qwen4-35b-a3b', providerID: 'custom' }
  const config = {
    provider: {
      custom: { models: { 'qwen4-35b-a3b': { limit: { context: 400000, output: 131072 } } } }
    }
  }
  assert.equal(main.limitFromProviderConfig(config, model), 400000)
  assert.equal(main.limitFromProviderConfig({ provider: {} }, model), null)
  const body = { custom: { models: { 'qwen4-35b-a3b': { limit: { context: 400000 } } } } }
  assert.equal(main.limitFromCatalogBody(body, model), 400000)
  assert.equal(main.limitFromCatalogBody(body, { id: 'other', providerID: 'custom' }), null)
})

test('answers with an unfocused snapshot when no workspace is focused', async () => {
  const host = mockHost({ settings: { scanContextSources: false } })
  const worker = await mountWorker(main, { host })
  const answer = await worker.request('session.snapshot', {})
  assert.equal(answer.focused, false)
  assert.equal(answer.workspace, null)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reports the focused workspace, its agents and its running session', async () => {
  const host = mockHost({
    settings: { scanContextSources: false },
    results: {
      'workspace.readContext': {
        workspaceId: 'repo-1::/Users/demo/ltm_gateway',
        branch: 'daily-token-split',
        displayName: 'ltm_gateway',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'repo-1::/Users/demo/ltm_gateway',
            kind: 'worktree',
            name: 'ltm_gateway',
            project: 'ltm_gateway',
            projectId: 'p1',
            path: '/Users/demo/ltm_gateway',
            branch: 'daily-token-split',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 't1',
            title: 'Ship the thing',
            agent: 'opencode',
            state: 'working',
            stateStartedAt: 1,
            sessionId: 's1'
          }
        ]
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 's1',
            agent: 'opencode',
            title: 'Ship the thing',
            workspaceId: 'repo-1::/Users/demo/ltm_gateway',
            hostId: 'local',
            branch: 'daily-token-split',
            createdAt: null,
            updatedAt: 2,
            messageCount: 4,
            totalTokens: 96200,
            running: true
          }
        ],
        truncated: false
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const answer = await worker.request('session.snapshot', { force: true })
  assert.equal(answer.focused, true)
  assert.equal(answer.workspace?.project, 'ltm_gateway')
  assert.equal(answer.agents.length, 1)
  assert.equal(answer.session?.totalTokens, 96200)
  assert.equal(answer.session?.running, true)
  // The mock path is not a readable Git repo, the scan setting is off, and session s1 has no
  // rows in this machine's agent store.
  assert.equal(answer.git, null)
  assert.equal(answer.sources, null)
  assert.equal(answer.contextEstimate, null)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('keeps the high-water token count when a running session reads zero', async () => {
  let calls = 0
  const host = mockHost({
    settings: { scanContextSources: false },
    results: {
      'workspace.readContext': {
        workspaceId: 'repo-1::/Users/demo/ltm_gateway',
        branch: 'main',
        displayName: 'ltm_gateway',
        terminals: []
      },
      // A running session whose history record reads zero on the second call, as it does
      // mid-turn between flushes.
      'agent.listSessions': () => {
        calls += 1
        return {
          sessions: [
            {
              sessionId: 's9',
              agent: 'opencode',
              title: 't',
              workspaceId: 'repo-1::/Users/demo/ltm_gateway',
              hostId: 'local',
              branch: 'main',
              createdAt: null,
              updatedAt: calls,
              messageCount: calls,
              totalTokens: calls === 1 ? 5000 : 0,
              running: true
            }
          ],
          truncated: false
        }
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const first = await worker.request('session.snapshot', { force: true })
  assert.equal(first.session?.totalTokens, 5000)
  const second = await worker.request('session.snapshot', { force: true })
  assert.equal(second.session?.totalTokens, 5000)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('degrades when the session history cannot be read', async () => {
  const host = mockHost({
    settings: { scanContextSources: false },
    results: {
      'workspace.readContext': {
        workspaceId: 'repo-1::/Users/demo/ltm_gateway',
        branch: 'main',
        displayName: 'ltm_gateway',
        terminals: []
      },
      'agent.listSessions': { code: 'action_failed', message: 'no history here' }
    }
  })
  const worker = await mountWorker(main, { host })
  const answer = await worker.request('session.snapshot', { force: true })
  assert.equal(answer.focused, true)
  assert.equal(answer.session, null)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})