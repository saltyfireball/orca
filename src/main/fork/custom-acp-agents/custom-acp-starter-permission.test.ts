// BAD-2305: `orca agent launch --agent <saved custom agent>` from a chat runs no wider than that chat.
// With Full access as the owner's default, through the CLI's evidence, the RPC dispatcher, the real
// method, runtime and chat host; the made-up agent pebble is saved and its chats stay at rest.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { FORK_CUSTOM_ACP_AGENT_METHODS } from '../../runtime/rpc/methods/fork/fork-custom-acp-agents'
import { resetForkCustomAcpEnvStoreForTests } from './custom-acp-agent-env-store'
import { resetForkCustomAcpAgentsHostForTests } from './custom-acp-agents-host'
import { customAcpRuntime, requireHost, savePebble } from './custom-acp.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

let work = ''
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'custom-acp-starter-data-'))
  work = mkdtempSync(join(tmpdir(), 'custom-acp-starter-work-'))
})
afterEach(async () => {
  await stopStructuredAgentSessionRuntime()
  await closeTestStores()
  resetForkCustomAcpAgentsHostForTests()
  resetForkCustomAcpEnvStoreForTests()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
})

// Builds the real runtime and chat host and creates four chats: seconds, not ms.
it('a chat starts a saved custom agent on its own mode, a person on the default', async () => {
  const { runtime, store } = await customAcpRuntime(testState.dir, work)
  await savePebble(runtime, join(testState.dir, 'report.jsonl'))
  const dispatcher = new RpcDispatcher({ runtime, methods: FORK_CUSTOM_ACP_AGENT_METHODS })
  const method = 'fork.customAcpAgents.startChat'
  /** The new chat; `from` is the chat whose agent ran the orca command, none for a person. */
  const start = async (from?: string): Promise<{ id: string; mode: unknown }> => {
    const evidence = new OrchestrationRequestEvidence(from ? { ORCA_AGENT_SESSION_ID: from } : {})
    const reply = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method,
        params: { name: 'pebble', worktree: `id:r1::${work}` },
        ...evidence.envelopeFor(method, { remote: false, mutation: true, requestId: undefined })
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(reply, JSON.stringify(reply)).toMatchObject({
      ok: true,
      result: { sessionId: expect.any(String) }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matched just above.
    const id = (reply as { result: { sessionId: string } }).result.sessionId
    return { id, mode: requireHost().deps.store.getRecord(id)?.permissionMode }
  }

  store.updateSettings({ agentPermissionDefault: 'ask' })
  const onAsk = await start()
  expect(onAsk.mode).toBe('ask')
  store.updateSettings({ agentPermissionDefault: 'full-access' })
  const byPerson = await start()
  expect(byPerson.mode).toBe('full-access')
  expect((await start(onAsk.id)).mode).toBe('ask')
  expect((await start(byPerson.id)).mode).toBe('full-access')
}, 60_000)
