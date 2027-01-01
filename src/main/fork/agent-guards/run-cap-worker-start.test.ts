// BAD-2321, BAD-2370: a Run at its spend cap starts no more workers, by any command. The real worker start, orchestration
// database, usage ledger and guards service; only the worker's terminal is stood in for.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => ({ dir: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', async (original) => ({
  ...(await original<object>()),
  getProfileUserDataPath: () => live.dir
}))

import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { AgentLaunch } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { FORK_USAGE_NO_TOKENS } from '#shared/fork/usage-ledger'
import { startRemoteOwnedWorker } from '../../runtime/orchestration/federation/remote-owned/remote-owned-start'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { launchAgentOnHost } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { startWorker } from '../../runtime/rpc/methods/orchestration/worker/worker-start-method'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../../runtime/rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import {
  forkUsageLedgerObserveTranscriptDelta,
  installForkUsageLedgerService
} from '../usage-ledger/usage-ledger-service'
import { withFlatParts } from '../flat-runtime.test-fixture'
import { forkResultSchemaUseDb } from '../completion-contract/result-schema-live'
import { setAgentGuardTerminalLinks } from './agent-guards-run-index'
import { forkAgentGuardEngine, startForkAgentGuards } from './agent-guards-service'

const REFUSED = {
  code: 'run_spend_cap_reached',
  message: expect.stringMatching(
    /^Refused: this Run's agents spent \$\d+\.\d\d, past its spend cap of \$1\.00\. .*cap is raised\. No effects/
  )
}
const LEAD = testOrcaSessionId('5b2e7d3f-9c4a-4f8b-8d26-1e3c7f9a2b48')

let world: WorkerReleaseFixture
let clock = 0

beforeAll(async () => {
  live.dir = mkdtempSync(join(tmpdir(), 'run-cap-start-'))
  installForkUsageLedgerService({
    filePath: join(live.dir, 'ledger.json'),
    readSettings: () => undefined,
    chatMeta: () => undefined
  })
  vi.stubEnv('VITEST', '')
  startForkAgentGuards(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guards read only the settings, the worktrees and the database here.
    withFlatParts({
      requireStore: () => ({ getSettings: () => ({}) }),
      getWorktreePs: async () => ({ worktrees: [] }),
      getExistingOrchestrationDb: () => null
    }) as never
  )
  await vi.waitFor(() => expect(forkAgentGuardEngine()).not.toBeNull(), { timeout: 10_000 })
  vi.unstubAllEnvs()
  setAgentGuardTerminalLinks({
    handleOf: () => undefined,
    paneOf: (handle) => (handle === 'term_coord' ? coordinatorPaneKey : undefined)
  })
})
afterAll(() => rmSync(live.dir, { recursive: true, force: true }))

beforeEach(() => {
  world = createWorkerReleaseFixture()
  forkResultSchemaUseDb(world.db)
  // Past the few seconds the guards keep a Run's sum.
  clock += 60_000
  // Moves on from the live clock the guards run on.
  const now = Date.now() + clock
  vi.spyOn(Date, 'now').mockReturnValue(now)
})
afterEach(() => {
  world.db.close()
  vi.restoreAllMocks()
})

const caps = () => forkAgentGuardEngine()!.caps
const tasks = () => world.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()?.n

function spend(id: string): void {
  forkUsageLedgerObserveTranscriptDelta(id, 'claude', 'claude-sonnet-4-5', {
    ...FORK_USAGE_NO_TOKENS,
    inputTokens: 1_000_000
  })
}

/** The coordinator, still in its turn, spends more than the 1 USD cap its Run was given. */
async function overCap(id: string): Promise<void> {
  await caps().setRunCap(id, 1)
  spend(id)
}

const params = (extra: Record<string, unknown> = {}) =>
  WorkerStartParams.parse({
    spec: 'Build the parser.',
    agent: 'codex',
    from: 'term_coord',
    ...extra
  })

it('refuses a start and a retry once the Run spent its cap, writing nothing, until the cap is raised', async () => {
  // Spent before the cap was set, which counts from then.
  spend(coordinatorPaneKey)
  await caps().setRunCap(coordinatorPaneKey, 1)
  const failed = await world.startSettledWorker('failed')
  spend(coordinatorPaneKey)
  const before = tasks()
  await expect(startWorker(params(), { runtime: world.runtime })).rejects.toMatchObject(REFUSED)
  await expect(
    world.call('orchestration.workerStart', {
      task: failed.taskId,
      retryOf: failed.dispatchId,
      from: 'term_coord',
      agent: 'codex'
    })
  ).rejects.toMatchObject(REFUSED)
  expect(tasks()).toBe(before)
  await caps().setRunCap(coordinatorPaneKey, 50)
  await expect(startWorker(params(), { runtime: world.runtime })).resolves.toMatchObject({
    state: 'ready'
  })
})

it('refuses a start on a paired server before that server is asked', async () => {
  await overCap(coordinatorPaneKey)
  const server = vi.spyOn(world.runtime.parts.orchestration, 'resolveOrchestrationWorkerServer')
  await expect(
    startRemoteOwnedWorker(
      world.runtime,
      params({ on: 'server', worktree: 'id:repo::worktree' }),
      { runtime: world.runtime },
      'request-1'
    )
  ).rejects.toMatchObject(REFUSED)
  expect(server).not.toHaveBeenCalled()
})

it("reads a chat coordinator's Run, and starts as before for a Run with no cap", async () => {
  const address = formatOrcaSessionAddress(LEAD)
  const orchestrationCaller = {
    address,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: LEAD,
    sessionId: LEAD,
    workspaceId: 'repo::worktree'
  }
  const start = () =>
    startWorker(params({ from: address, worktree: 'id:repo::worktree' }), {
      runtime: world.runtime,
      orchestrationCaller
    })
  await overCap(LEAD)
  await expect(start()).rejects.toMatchObject(REFUSED)
  await caps().setRunCap(LEAD, 0)
  await expect(start()).resolves.toMatchObject({ state: 'ready' })
})

it('refuses dispatch --inject into a running agent, writing nothing, until the cap is raised', async () => {
  const typed = vi.mocked(world.runtime.parts.input.sendTerminalAgentPrompt)
  const task = world.db.tasks.createTask({ spec: 'Build the lexer.', runId: world.activeRunId })
  const dispatch = (inject: boolean) =>
    world.call('orchestration.dispatch', {
      task: task.id,
      to: 'term_worker',
      from: 'term_coord',
      inject
    })
  await overCap(coordinatorPaneKey)
  await expect(dispatch(true)).rejects.toMatchObject(REFUSED)
  expect(typed).not.toHaveBeenCalled()
  expect(world.db.tasks.getTask(task.id)?.status).toBe('ready')
  await caps().setRunCap(coordinatorPaneKey, 50)
  await dispatch(true)
  expect(typed).toHaveBeenCalledTimes(1)
})

it("refuses an agent launch from an agent of the Run, never a person's", async () => {
  const store = partialRuntimeStore({ getSettings: () => ({}), getRepos: () => [] })
  vi.spyOn(world.runtime.parts.host, 'requireStore').mockReturnValue(store)
  const launch = (context: object) =>
    launchAgentOnHost(
      AgentLaunch.parse({
        agent: 'codex',
        target: { kind: 'existing', worktree: 'id:repo::worktree' },
        surface: 'terminal'
      }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the runtime and the caller
      { runtime: world.runtime, ...context } as never
    )
  const agentIn = vi
    .spyOn(world.runtime.parts.agents, 'getTerminalAgentStatus')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only isRunningAgent is read
    .mockResolvedValue({ isRunningAgent: true } as never)
  const shell = {
    caller: { kind: 'local-cli' },
    orchestrationCompatibilityEvidence: { terminalHandle: 'term_coord' }
  }
  await overCap(coordinatorPaneKey)
  await expect(launch(shell)).rejects.toMatchObject(REFUSED)
  // No workspace of that name here, so a launch that was let through ends at its lookup.
  const letThrough = (context: object) =>
    expect(launch(context)).rejects.toThrow('selector_not_found')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only isRunningAgent is read
  agentIn.mockResolvedValue({ isRunningAgent: false } as never)
  await letThrough(shell)
  await letThrough({ caller: { kind: 'desktop' } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only isRunningAgent is read
  agentIn.mockResolvedValue({ isRunningAgent: true } as never)
  await caps().setRunCap(coordinatorPaneKey, 50)
  await letThrough(shell)
})
