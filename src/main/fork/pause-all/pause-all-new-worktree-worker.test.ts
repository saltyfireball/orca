// BAD-2260: Pause all pressed while a terminal worker's new worktree is being made. The real
// worker-start, runtime, git, orchestration database and switch; the press comes from the store's
// write of the new worktree, and a stand-in where a terminal would open records each agent.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { launchFederatedWorkerAgent } from '../../runtime/orchestration/legacy-remote/federated-worker-agent-launch'
import { startWorker } from '../../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { git, programsProject } from '../repo-programs-off/repo-programs-off.test-support'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from './pause-all-state'
import { PAUSE_ALL_WORKER_START_CODE } from './pause-all-terminal-worker-start'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('#shared/app-lifecycle/app-environment', async (importOriginal) => {
  const real = await importOriginal<{ getAppEnvironment: () => object }>()
  return {
    ...real,
    getAppEnvironment: () =>
      Object.create(real.getAppEnvironment(), { getPath: { value: () => paths.userData } }),
    hasAppEnvironment: () => paths.userData !== ''
  }
})

const roots: string[] = []
let db: OrchestrationDb
let pressed: Promise<unknown> = Promise.resolve()
beforeEach(() => {
  resetForkPauseAllCacheForTests()
  db = new OrchestrationDb(':memory:')
})
afterEach(async () => {
  await pressed
  db.close()
  resetForkPauseAllCacheForTests()
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
  await removeTempDirs(roots.splice(0))
})

const press = (): void => {
  pressed = writeForkPauseAll(true, { by: 'test' })
}

/** A project whose first worktree runs `whileMade` once it is on disk. */
function project(whileMade: () => void) {
  const agents: string[] = []
  const metas = new Map<string, object>()
  const made = programsProject(roots, false, {
    getWorktreeMeta: (id: string) => metas.get(id),
    getAllWorktreeMeta: () => Object.fromEntries(metas),
    setWorktreeMeta: (id: string, meta: object) => {
      if (metas.size === 0) {
        whileMade()
      }
      const saved = { ...metas.get(id), ...meta }
      metas.set(id, saved)
      return saved
    }
  })
  paths.userData = join(made.root, 'data')
  mkdirSync(paths.userData)
  const { runtime, repo } = made
  runtime.parts.crew.setOrchestrationDb(db)
  vi.spyOn(runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
  vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockReturnValue(
    'tab-c::22222222-2222-4222-8222-222222222222'
  )
  vi.spyOn(runtime.parts.records, 'getTerminalProcessIncarnation').mockReturnValue('pid-c')
  vi.spyOn(runtime.parts.queries, 'showTerminal').mockImplementation(
    async (handle) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only the coordinator's handle and workspace.
      ({ handle, worktreeId: `${repo.id}::${repo.path}`, status: 'running' }) as never
  )
  vi.spyOn(runtime.parts.launches, 'createTerminal').mockImplementation(
    async (_selector, options = {}) => {
      const agent = options.launchAgent ?? options.startupAgent
      if (agent) {
        agents.push(agent)
      }
      throw new Error('stopped at the terminal')
    }
  )
  const start = (extra: object) =>
    startWorker(WorkerStartParams.parse({ agent: 'claude', from: 'term_coordinator', ...extra }), {
      runtime
    })
  const worktrees = (): string[] =>
    git(repo.path, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length))
      .slice(1)
  return { runtime, repo, agents, start, worktrees }
}

const fresh = (repo: { id: string }) => ({
  spec: 'Build the parser.',
  name: 'parser',
  worktree: 'new-top-level',
  repo: `id:${repo.id}`
})
const dispatches = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the columns selected here.
  db.db.prepare('SELECT id, task_id, status, last_failure FROM dispatch_contexts').all() as {
    id: string
    task_id: string
    status: string
    last_failure: string | null
  }[]

// Real git makes a worktree in each case, which a busy machine does slowly.
const GIT_TIMEOUT_MS = 60_000

// Makes a real git worktree, as above.
it(
  'starts no agent, keeps the worktree, gives the usual refusal, and the next try uses that worktree',
  async () => {
    const { repo, agents, start, worktrees } = project(press)
    const receipt = await start(fresh(repo))
    expect(agents).toEqual([])
    expect(receipt).toMatchObject({
      lastError: expect.stringMatching(
        /Paused by pause-all.*start it again after `orca resume-all`/
      )
    })
    const made = worktrees()
    expect(made).toHaveLength(1)
    const [dispatch] = dispatches()
    expect(dispatch).toMatchObject({
      status: 'failed',
      last_failure: expect.stringContaining('Paused by pause-all')
    })

    await pressed
    await writeForkPauseAll(false, { by: 'test' })
    await start({ task: dispatch!.task_id, retryOf: dispatch!.id })
    expect(agents).toEqual(['claude'])
    expect(worktrees()).toEqual(made)
  },
  GIT_TIMEOUT_MS
)

// Makes a real git worktree, as above.
it(
  'starts the agent in its new worktree when nothing is paused',
  async () => {
    const { repo, agents, start, worktrees } = project(() => {})
    await start(fresh(repo))
    expect(agents).toEqual(['claude'])
    expect(worktrees()).toHaveLength(1)
  },
  GIT_TIMEOUT_MS
)

// Makes a real git worktree, as above.
it(
  'does the same for a worker a paired computer starts here over the older attach',
  async () => {
    const { runtime, repo, agents, worktrees } = project(press)
    vi.spyOn(db.remoteAttachments, 'recordRemoteAttachmentStage').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch ignores what recording a stage returns.
      undefined as never
    )
    const launched = launchFederatedWorkerAgent({
      runtime,
      db,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields of the attach request.
      params: {
        dispatchId: 'ctx_sample',
        taskId: 'task_sample',
        repo: `id:${repo.id}`,
        name: 'parser'
      } as never,
      agent: 'claude',
      launchPreferences: undefined,
      setupSource: 'orchestration_default',
      effects: [],
      onSetup: () => {},
      onStage: () => {}
    })
    await expect(launched).rejects.toMatchObject({
      code: PAUSE_ALL_WORKER_START_CODE,
      message: expect.stringContaining('Paused by pause-all')
    })
    expect(agents).toEqual([])
    expect(worktrees()).toHaveLength(1)
  },
  GIT_TIMEOUT_MS
)
