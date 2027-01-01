// BAD-2369 (FORK.md "Removing a project names its workers in other projects"): the real RPC
// dispatcher, runtime, store and orchestration database. A removed project's chat has a worker in
// another project; it is named with that project, goes on after the removal, and ends only when a
// person stops it. Only the chats' record store and the worker's own process are stand-ins.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type {
  ForkProjectWorkersLeft,
  ForkProjectWorkersStopped
} from '#shared/fork/project-workers-left'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { standInSessionHost } from '../session-host.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
const sessionHost = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => sessionHost.current
  })
)
vi.mock('../../runtime/rpc/methods/orchestration/worker/stop/single-worker-stop', () => ({
  stopSingleWorker: async (
    runtime: { parts: { orchestration: { getOrchestrationDb: () => OrchestrationDb } } },
    dispatchId: string
  ) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')
    db.workerStops.settleWorkerStop(dispatchId)
    return { dispatchId, state: 'stopped', alreadySettled: false, processAction: 'none' }
  }
}))
vi.mock(
  '../../runtime/rpc/methods/orchestration/worker/release/worker-bound-terminal-close',
  () => ({
    closeStoppedWorkerTerminals: async () => {}
  })
)

const LAB_CHAT = '11111111-1111-4111-8111-111111111111'
const SHOP_CHAT = '22222222-2222-4222-8222-222222222222'
const DESKTOP: RpcCallerIdentity = { kind: 'desktop' }
let db: OrchestrationDb

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-project-workers-left-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  db = new OrchestrationDb(':memory:')
})
afterEach(async () => {
  db.close()
  sessionHost.current = null
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

async function host() {
  const store = await createStore()
  for (const id of ['lab', 'shop']) {
    store.addRepo(
      makeRepo({ id, path: join(testState.dir, id), displayName: `The ${id}`, kind: 'folder' })
    )
  }
  const chat = (sessionId: string, repoId: string) => ({
    sessionId,
    provider: 'claude',
    location: {
      workspaceId: `${repoId}::${join(testState.dir, repoId)}`,
      executionHostId: 'local'
    },
    ownerObservation: { claimStatus: 'released', deathEvidence: {} }
  })
  const chats = [chat(LAB_CHAT, 'lab'), chat(SHOP_CHAT, 'shop')]
  const find = (id: string) => chats.find(({ sessionId }) => sessionId === id)
  sessionHost.current = standInSessionHost({
    listConversations: () => chats,
    getConversation: find,
    getRecord: find,
    listRecords: () => chats
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never, undefined, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a removal only lists this host's terminals, and there are none.
    getLocalProvider: () => ({ listProcesses: async () => [] }) as never
  })
  runtime.parts.crew.setOrchestrationDb(db)
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  const call = async <T>(method: string, params: object, caller = DESKTOP): Promise<T> => {
    const reply = await dispatcher.dispatch(
      { id: method, authToken: 'tok', method, params },
      { caller }
    )
    if (!reply.ok) {
      throw new Error(`${method}: ${reply.error.message}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller names the method's reply.
    return reply.result as T
  }
  const worker = (startedBy: string, repoId: string, name: string): string => {
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'Check it',
      displayName: name
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
      .run(startedBy, dispatch.id)
    db.db
      .prepare(
        "UPDATE worker_dispatches SET state = 'ready', worktree_id = ? WHERE dispatch_id = ?"
      )
      .run(`${repoId}::${join(testState.dir, repoId)}`, dispatch.id)
    return dispatch.id
  }
  return {
    store,
    call,
    worker,
    left: (repoId: string) =>
      call<ForkProjectWorkersLeft>('fork.projectWorkersLeft.read', {
        projects: [{ repoId, hostId: 'local' }]
      }),
    stateOf: (id: string) => db.workerDispatches.getWorkerDispatch(id)?.state
  }
}

it("names a removed project's worker in another project, and ends it only when a person stops it", async () => {
  const h = await host()
  const away = h.worker(LAB_CHAT, 'shop', 'Price check')
  h.worker(LAB_CHAT, 'lab', 'Inside the project')
  const other = h.worker(SHOP_CHAT, 'shop', "Another project's")

  expect(await h.left('lab')).toEqual({
    workers: [{ dispatchId: away, name: 'Price check', project: 'The shop' }]
  })
  await h.call('repo.rm', { repo: 'id:lab' })
  expect(h.store.getRepos().map(({ id }) => id)).toEqual(['shop'])
  expect(h.stateOf(away)).toBe('ready')

  await expect(
    h.call('fork.projectWorkersLeft.stop', { dispatchIds: [away] }, { kind: 'local-cli' })
  ).rejects.toThrow('Only a person')
  expect(h.stateOf(away)).toBe('ready')
  expect(
    await h.call<ForkProjectWorkersStopped>('fork.projectWorkersLeft.stop', { dispatchIds: [away] })
  ).toEqual({ notStopped: [] })
  expect(h.stateOf(away)).toBe('stopped')
  expect(h.stateOf(other)).toBe('ready')
})

it('names none for a project whose workers all work inside it', async () => {
  const h = await host()
  h.worker(SHOP_CHAT, 'shop', 'Inside')
  h.worker(LAB_CHAT, 'shop', "Another project's")
  expect(await h.left('shop')).toEqual({ workers: [] })
})
