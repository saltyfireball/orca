// BAD-2238: a Codex app-server that hangs before it reads anything is ended and replaced. The real
// catalog service, probe, sessions and processes run; only the codex file is a stand-in.
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createCodexModelCatalogProbe } from '../../codex/structured/catalog/codex-model-catalog-probe'
import { createAgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createStandInCodex } from './codex-hung-start.test-fixture'

const REAL_WAIT = { timeout: 15_000, interval: 50 }

function standInCodex() {
  const codex = createStandInCodex()
  vi.stubEnv('ORCA_USER_DATA_PATH', codex.root)
  onTestFinished(() => codex.dispose())
  return codex
}

function catalogOf(codex: ReturnType<typeof createStandInCodex>) {
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () =>
      agentSessionAccountHome({ accountHomeVariable: 'CODEX_HOME' }, codex.home),
    recordWorkspacePath: async () => null,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: {
      codex: createCodexModelCatalogProbe({
        resolveCommand: () => ({ command: codex.command, prefixArgs: [] }),
        resolveEnvironment: async () => ({ PATH: process.env.PATH, HOME: codex.root })
      })
    }
  })
  onTestFinished(() => service.stop())
  return async () => {
    const answer = await service.read({ agent: 'codex', waitForListing: true })
    return answer.origin === 'unknown' ? answer : answer.models.map((model) => model.id)
  }
}

// Timers follow the real clock, and a test may skip ahead on them; processes always run in real time.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.skipIf(process.platform === 'win32')(
  'lists models again after a codex that hung before it read anything',
  async () => {
    const codex = standInCodex()
    codex.hang(true)
    const read = catalogOf(codex)
    const first = read()
    await vi.waitFor(() => expect(codex.starts()).toHaveLength(1), REAL_WAIT)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await first).toMatchObject({ origin: 'unknown' })
    codex.hang(false)
    await vi.waitFor(() => expect(codex.alive()).toEqual([]), REAL_WAIT)

    // A new start is held back for 5 s once the stop is done, which the test cannot see.
    await vi.waitFor(async () => expect(await read()).toEqual(['stand-in-model']), REAL_WAIT)
    expect(codex.starts()).toHaveLength(2)
  },
  60_000
)

it.skipIf(process.platform === 'win32')(
  'waits for a slow codex that does start',
  async () => {
    const codex = standInCodex()
    codex.slow()
    const listed = catalogOf(codex)()
    await vi.waitFor(() => expect(codex.starts()).toHaveLength(1), REAL_WAIT)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await listed).toEqual(['stand-in-model'])
    expect(codex.starts()).toHaveLength(1)
  },
  60_000
)
