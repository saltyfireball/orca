// BAD-2118: a real chat's shell call that commits reaches the CI run watcher through the real chat
// host's committed rows (the hook in structured-agent-session-host-assembly.ts), and no other call does.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import { resetForkCustomAcpEnvStoreForTests } from '../custom-acp-agents/custom-acp-agent-env-store'
import { resetForkCustomAcpAgentsHostForTests } from '../custom-acp-agents/custom-acp-agents-host'
import {
  buildProviderSupervisor,
  callCustomAcp,
  customAcpRuntime,
  savePebble,
  sendChat,
  until,
  waitForRow
} from '../custom-acp-agents/custom-acp.test-fixture'
import { setCiRunCallWatcher } from './ci-run-commits'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

// Starts a real agent program under Orca's supervisor and the real chat host: seconds, not ms.
it("tells the watcher of a chat's commit call, and of nothing else it does", async () => {
  const appRoot = buildProviderSupervisor()
  const work = mkdtempSync(join(tmpdir(), 'ci-run-commits-work-'))
  testState.dir = mkdtempSync(join(tmpdir(), 'ci-run-commits-data-'))
  const told: string[] = []
  try {
    const { runtime } = await customAcpRuntime(appRoot, work)
    await savePebble(runtime, `${work}-report.jsonl`)
    setCiRunCallWatcher((sessionId) => told.push(sessionId))
    const { sessionId } = await callCustomAcp<{ sessionId: string }>(
      runtime,
      'fork.customAcpAgents.startChat',
      { name: 'pebble', worktree: `id:r1::${work}`, prompt: 'hello pebble, about git commit' }
    )
    await waitForRow(sessionId, 'Pebble heard you.')
    expect(told).toEqual([])
    await sendChat(sessionId, 'please commit')
    await until(() => (told.length > 0 ? true : null), 'the commit call')
    expect(new Set(told)).toEqual(new Set([sessionId]))
  } finally {
    setCiRunCallWatcher(null)
    await stopStructuredAgentSessionRuntime()
    await closeTestStores()
    resetForkCustomAcpAgentsHostForTests()
    resetForkCustomAcpEnvStoreForTests()
    for (const path of [appRoot, work, testState.dir, `${work}-report.jsonl`]) {
      rmSync(path, { recursive: true, force: true })
    }
  }
}, 60_000)
