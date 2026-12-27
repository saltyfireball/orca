// BAD-1829: a worktree create on a nearly full disk is refused before git runs. A worker start, an
// automation run's create and an agent's `worktree.create` get the host, the free space and the
// cleanup commands; a person's create from the app goes on with Create anyway; a read that fails
// or takes over a second lets the create go on. The real RPC, runtime create and git; only the
// free-space read is a stand-in.
import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isDiskAlmostFull } from '../../../shared/diagnostics/perf-notice-signals'
import { isForkLowDiskCreateRefusal } from '../../../shared/fork/low-disk-create'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { buildAutomationWorktreeCreateArgs } from '../../automations/launch/automation-workspace-create'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree'
import { createWorkerWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import { withFlatStores } from '../flat-runtime.test-fixture'
import {
  programsProject,
  type ProgramsProject
} from '../repo-programs-off/repo-programs-off.test-support'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('./free-space-read', () => ({ readVolumeFreeSpace: read }))

const GB = 1024 ** 3
const FULL = { freeBytes: 2 * GB, totalBytes: 500 * GB }
const roots: string[] = []
let p: ProgramsProject
beforeEach(() => {
  p = programsProject(roots, true)
  read.mockReset()
  read.mockResolvedValue(FULL)
})
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

function expectRefusal(error: unknown) {
  expect(isForkLowDiskCreateRefusal(error)).toBe(true)
  const message = (error as Error).message
  expect(message).toContain(hostname())
  expect(message).toContain('2.0 GB free of 500.0 GB')
  expect(message).toContain('orca workspace cleanup preview')
  expect(message).toContain('orca workspace reclaim')
}

let requests = 0
async function rpcCreate(params: Record<string, unknown>) {
  const dispatcher = new RpcDispatcher({ runtime: p.runtime, methods: WORKTREE_METHODS })
  const name = `ws-${++requests}`
  const response = await dispatcher.dispatch({
    id: `req-${requests}`,
    authToken: 'tok',
    method: 'worktree.create',
    params: { repo: `id:${p.repo.id}`, name, setupDecision: 'skip', ...params }
  })
  return { response, path: join(p.root, 'ws', name) }
}

describe('the nearly-full-disk threshold', () => {
  it('is under 10 GB, or under 5% of a small disk', () => {
    expect(isDiskAlmostFull({ freeBytes: 9 * GB, totalBytes: 1000 * GB })).toBe(true)
    expect(isDiskAlmostFull({ freeBytes: 11 * GB, totalBytes: 1000 * GB })).toBe(false)
    expect(isDiskAlmostFull({ freeBytes: 4 * GB, totalBytes: 100 * GB })).toBe(true)
    expect(isDiskAlmostFull({ freeBytes: 6 * GB, totalBytes: 100 * GB })).toBe(false)
  })
})

describe('a worktree create on a nearly full disk (BAD-1829)', () => {
  it('refuses a worker start before git runs, naming the host, the free space and the cleanup', async () => {
    const error = await createWorkerWorktree({
      runtime: p.runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation records only worker stages.
      db: withFlatStores({ recordWorkerStage: () => {} }) as never,
      dispatchId: 'ctx_sample',
      requestedWorktree: 'new-top-level',
      target: { repoSelector: `id:${p.repo.id}` },
      params: { name: 'worker-one', from: 'term_sample', setup: 'skip' },
      agent: 'claude',
      terminalTitle: 'worker',
      withAgentTerminal: false,
      effects: []
    }).catch((e: unknown) => e)
    expectRefusal(error)
    expect(existsSync(join(p.root, 'ws', 'worker-one'))).toBe(false)
    expect(read).toHaveBeenCalledWith(join(p.root, 'ws'))
  }, 60_000)

  it("refuses an automation run's new workspace", async () => {
    const args = buildAutomationWorktreeCreateArgs({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create reads these fields only.
      automation: { id: 'auto-1', name: 'Nightly', agentId: 'claude', prompt: 'Run it' } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      run: { id: 'run-1', title: 'Nightly', scheduledFor: 0 } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sample project.
      repo: p.repo as never
    })
    expectRefusal(
      await p.runtime.parts.workspaceCreation.createManagedWorktree(args).catch((e: unknown) => e)
    )
  }, 60_000)

  it("goes on with a person's Create anyway, and refuses an agent's", async () => {
    const plain = await rpcCreate({})
    expect(plain.response.ok).toBe(false)
    expect(JSON.stringify(plain.response)).toContain('Not enough free disk space')
    expect(existsSync(plain.path)).toBe(false)

    const agent = await rpcCreate({ forkCreateAnyway: true, callerAgentMarker: 'CLAUDECODE' })
    expect(agent.response.ok).toBe(false)
    expect(existsSync(agent.path)).toBe(false)

    const person = await rpcCreate({ forkCreateAnyway: true })
    expect(person.response.ok).toBe(true)
    expect(existsSync(join(person.path, 'a.dat'))).toBe(true)
  }, 60_000)

  it('lets the create go on when the read fails or takes over a second', async () => {
    read.mockRejectedValueOnce(new Error('statfs failed'))
    expect((await rpcCreate({})).response.ok).toBe(true)
    read.mockReturnValueOnce(new Promise(() => {}))
    const started = Date.now()
    expect((await rpcCreate({})).response.ok).toBe(true)
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 60_000)

  it('lets a create on a disk with room go on', async () => {
    read.mockResolvedValue({ freeBytes: 200 * GB, totalBytes: 500 * GB })
    expect((await rpcCreate({})).response.ok).toBe(true)
  }, 60_000)
})
