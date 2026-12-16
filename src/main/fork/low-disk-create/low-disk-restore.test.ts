// BAD-1857: a restore writes a checkout as a create does, so a nearly full disk refuses it too: the
// restore of an archived workspace (`worktree.restore`) and `orca worktree restore` from a snapshot
// (`fork.worktreeSnapshots.restore`). A person's Restore anyway goes on, an agent's does not, and a
// disk with room restores as before. The real RPC, runtime and git; only the free-space read is a
// stand-in.
import { existsSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { WORKTREE_ARCHIVE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree-archive-methods'
import { FORK_WORKTREE_SNAPSHOT_METHODS } from '../../runtime/rpc/methods/fork/fork-worktree-snapshots'
import {
  forkSnapshotBeforeWorktreeRemoval,
  installForkWorktreeSnapshots
} from '../worktree-snapshots/worktree-snapshot-service'
import {
  git,
  programsProject,
  type ProgramsProject
} from '../repo-programs-off/repo-programs-off.test-support'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('./free-space-read', () => ({ readVolumeFreeSpace: read }))

const GB = 1024 ** 3
const FULL = { freeBytes: 2 * GB, totalBytes: 500 * GB }
const roots: string[] = []
let p: ProgramsProject
let meta: Record<string, WorktreeMeta>

beforeEach(() => {
  meta = {}
  const store = {
    getWorktreeMeta: (id: string) => meta[id],
    getWorktreeMetaForHost: (id: string) => meta[id],
    getAllWorktreeMeta: () => meta,
    setWorktreeMeta: (target: string | { id: string }, patch: Partial<WorktreeMeta>) => {
      const id = typeof target === 'string' ? target : target.id
      meta[id] = { ...meta[id], ...patch } as WorktreeMeta
      return meta[id]
    }
  }
  p = programsProject(roots, true, store)
  read.mockReset()
  read.mockResolvedValue(FULL)
})
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

let requests = 0
async function dispatch(method: string, params: Record<string, unknown>) {
  const dispatcher = new RpcDispatcher({
    runtime: p.runtime,
    methods: [...WORKTREE_ARCHIVE_METHODS, ...FORK_WORKTREE_SNAPSHOT_METHODS]
  })
  return dispatcher.dispatch({ id: `req-${++requests}`, authToken: 'tok', method, params })
}

function expectRefusal(response: unknown) {
  const text = JSON.stringify(response)
  expect(text).toContain('Not enough free disk space')
  expect(text).toContain(hostname())
  expect(text).toContain('orca workspace cleanup preview')
}

/** An archived workspace: its branch kept, its folder gone, its row marked archived. */
function archivedWorkspace(name: string) {
  const path = join(p.root, 'ws', name)
  git(p.repo.path, 'branch', name)
  const id = `${p.repo.id}::${path}`
  meta[id] = {
    isArchived: true,
    archivedCheckout: { branch: name, head: git(p.repo.path, 'rev-parse', name), archivedAt: 1 }
  } as unknown as WorktreeMeta
  return { id, path }
}

describe('restoring an archived workspace on a nearly full disk (BAD-1857)', () => {
  it("is refused, goes on with a person's Restore anyway and not an agent's", async () => {
    const ws = archivedWorkspace('feature-one')
    const restore = (extra: Record<string, unknown> = {}) =>
      dispatch('worktree.restore', { worktree: `id:${ws.id}`, setupDecision: 'skip', ...extra })

    const plain = await restore()
    expect(plain.ok).toBe(false)
    expectRefusal(plain)
    expect(existsSync(ws.path)).toBe(false)
    expect(read).toHaveBeenCalledWith(ws.path)

    const agent = await restore({ forkRestoreAnyway: true, callerAgentMarker: 'CLAUDECODE' })
    expect(agent.ok).toBe(false)
    expectRefusal(agent)
    expect(existsSync(ws.path)).toBe(false)

    const person = await restore({ forkRestoreAnyway: true })
    expect(person.ok).toBe(true)
    expect(existsSync(join(ws.path, 'a.dat'))).toBe(true)
  }, 60_000)

  it('restores as before on a disk with room', async () => {
    read.mockResolvedValue({ freeBytes: 200 * GB, totalBytes: 500 * GB })
    const ws = archivedWorkspace('feature-two')
    const response = await dispatch('worktree.restore', {
      worktree: `id:${ws.id}`,
      setupDecision: 'skip'
    })
    expect(response.ok).toBe(true)
    expect(existsSync(join(ws.path, 'a.dat'))).toBe(true)
  }, 60_000)
})

describe('orca worktree restore from a snapshot on a nearly full disk (BAD-1857)', () => {
  async function snapshotted(name: string) {
    installForkWorktreeSnapshots({ getSettings: () => ({}) })
    const path = join(p.root, 'ws', name)
    git(p.repo.path, 'worktree', 'add', '-q', '-b', name, path)
    writeFileSync(join(path, 'notes.txt'), 'unsaved work\n')
    await forkSnapshotBeforeWorktreeRemoval(p.repo.path, path, false)
    git(p.repo.path, 'worktree', 'remove', '--force', path)
    const list = await dispatch('fork.worktreeSnapshots.list', {})
    const id = (list as { result: { snapshots: { id: string }[] } }).result.snapshots[0]?.id
    expect(id).toBeTruthy()
    return { id: id!, path }
  }

  it("is refused, goes on with a person's --restore-anyway and not an agent's", async () => {
    const snap = await snapshotted('feature-three')

    const plain = await dispatch('fork.worktreeSnapshots.restore', { id: snap.id })
    expect(plain.ok).toBe(false)
    expectRefusal(plain)
    expect(existsSync(snap.path)).toBe(false)

    const agent = await dispatch('fork.worktreeSnapshots.restore', {
      id: snap.id,
      forkRestoreAnyway: true,
      callerAgentMarker: 'CODEX_SANDBOX'
    })
    expect(agent.ok).toBe(false)
    expect(existsSync(snap.path)).toBe(false)

    const person = await dispatch('fork.worktreeSnapshots.restore', {
      id: snap.id,
      forkRestoreAnyway: true
    })
    expect(person.ok).toBe(true)
    expect(existsSync(join(snap.path, 'notes.txt'))).toBe(true)
  }, 60_000)

  it('restores as before on a disk with room', async () => {
    read.mockResolvedValue({ freeBytes: 200 * GB, totalBytes: 500 * GB })
    const snap = await snapshotted('feature-four')
    expect((await dispatch('fork.worktreeSnapshots.restore', { id: snap.id })).ok).toBe(true)
    expect(existsSync(join(snap.path, 'notes.txt'))).toBe(true)
  }, 60_000)
})
