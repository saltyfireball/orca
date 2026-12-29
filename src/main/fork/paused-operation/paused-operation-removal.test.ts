// BAD-2144: edits a paused `git rebase --autostash` set aside survive a delete. Real git, the real
// runtime removal, snapshot and restore, and the real cleanup pass.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { formatWorkspaceCleanupKeepCause } from '#shared/workspace-cleanup/workspace-cleanup-verdict-labels'
import { classifyWorktreeForceDeleteReason } from '#shared/worktree/removal/removal'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  disposeCleanupScenarios,
  makePR,
  NOW,
  runCleanupScenario
} from '../../workspaces/cleanup/workspace-cleanup-removal-scenario.test-fixture'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'
import { forkWithPersonNestedRepoWaiver } from '../nested-repo-work/nested-repo-waiver'
import {
  installForkWorktreeSnapshots,
  listForkWorktreeSnapshots,
  restoreForkWorktreeSnapshot
} from '../worktree-snapshots/worktree-snapshot-service'

installRealWorkerThreadChildProcesses()

const PERSON = { force: true, allowUnverifiedPtyStop: true }

let scratch: string
let repoPath: string
let checkout: string
let store: ReturnType<typeof partialRuntimeStore>

function git(cwd: string, ...args: string[]): string {
  const config = ['user.name=Orca', 'user.email=test@example.invalid', 'protocol.file.allow=always']
  return execFileSync('git', [...config.flatMap((entry) => ['-c', entry]), ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_SEQUENCE_EDITOR: `node -e "require('fs').writeFileSync(process.argv[1], 'break\\n')"`
    }
  }).trim()
}

/** Edits a tracked file, then stops an autostash rebase at a break: a clean status, no stash entry. */
function pauseRebase(path: string, file: string, text = 'set aside\n'): void {
  writeFileSync(join(path, file), text)
  git(path, 'rebase', '-q', '-i', '--autostash', 'HEAD')
  expect(git(path, 'status', '--porcelain')).toBe('')
  expect(git(path, 'stash', 'list')).toBe('')
}

async function newRepo(name: string): Promise<string> {
  const path = join(scratch, name)
  await mkdir(path)
  git(path, 'init', '-q', '-b', 'main')
  writeFileSync(join(path, 'file.txt'), 'base\n')
  git(path, 'add', '.')
  git(path, 'commit', '-qm', 'seed')
  return path
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-paused-operation-')))
  repoPath = await newRepo('repo')
  git(repoPath, 'worktree', 'add', '-qb', 'feature', join(scratch, 'checkout'))
  checkout = (await listWorktreesStrict(repoPath))[1]!.path
  await mkdir(join(scratch, 'records'))
  await loadWorktreeRemovalRecords(join(scratch, 'records'))
  const repo = { id: 'owner', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 1 }
  store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    removeWorktreeMeta: () => {},
    setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
  })
  installForkWorktreeSnapshots({ getSettings: () => ({}) })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  installForkWorktreeSnapshots({ getSettings: () => ({ forkWorktreeSnapshots: false }) })
  disposeCleanupScenarios()
  await removeTree(scratch)
})

function remove(options: { force?: boolean; allowUnverifiedPtyStop?: boolean }): Promise<unknown> {
  const runtime = new OrcaRuntimeService(store)
  vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
    terminals: [],
    totalCount: 0,
    truncated: false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teardown of a worktree with no sessions only lists the provider's processes.
  const provider = { listProcesses: async () => [] } as unknown as IPtyProvider
  vi.spyOn(runtime.parts.host, 'getLocalProvider').mockReturnValue(provider)
  return runtime.parts.workspaces.removeManagedWorktree(`id:owner::${checkout}`, {
    ...options,
    waitForBackgroundRemoval: true
  })
}

const refusalOf = (removal: Promise<unknown>) =>
  removal.then(
    () => 'removed',
    (error: Error) => error.message
  )
const deleteAfterNamed = () => {
  const seen = { ...PERSON, forkDeleteNestedRepos: true }
  return forkWithPersonNestedRepoWaiver(seen, () => remove(seen))
}

async function restore() {
  const { snapshots } = await listForkWorktreeSnapshots(store)
  expect(snapshots).toHaveLength(1)
  return restoreForkWorktreeSnapshot(store, { id: snapshots[0]!.id }, (_repo, restore) => restore())
}

// Each case runs dozens of real git processes, slow when other test files run beside it.
describe('a delete of a workspace with a paused rebase', { timeout: 30_000 }, () => {
  it('is refused with the operation named, then a Force Delete keeps the edit in the snapshot', async () => {
    pauseRebase(checkout, 'file.txt')
    const refusals = [
      await refusalOf(remove({})),
      await refusalOf(remove(PERSON)),
      await refusalOf(forkWithPersonNestedRepoWaiver(PERSON, () => remove(PERSON)))
    ]
    for (const refusal of refusals) {
      expect(refusal).toMatch(/paused rebase with edits Git set aside.*git rebase --abort/)
      expect(classifyWorktreeForceDeleteReason(refusal)).toBe('nested-repos')
    }
    expect(existsSync(checkout)).toBe(true)

    await deleteAfterNamed()
    expect(existsSync(checkout)).toBe(false)
    git(repoPath, 'reflog', 'expire', '--expire=now', '--all')
    git(repoPath, 'gc', '--quiet', '--prune=now')

    await restore()
    expect(readFileSync(join(checkout, 'file.txt'), 'utf8')).toBe('set aside\n')
    expect(git(checkout, 'status', '--porcelain')).toBe('M file.txt')
  })

  it('restores later edits as they were and leaves the set-aside ones in the stash', async () => {
    pauseRebase(checkout, 'file.txt')
    writeFileSync(join(checkout, 'file.txt'), 'edited while paused\n')
    await deleteAfterNamed()
    const { note } = await restore()
    expect(note).toMatch(/git stash/)
    expect(readFileSync(join(checkout, 'file.txt'), 'utf8')).toBe('edited while paused\n')
    expect(git(checkout, 'show', 'stash@{0}:file.txt')).toBe('set aside')
  })

  it('is refused for one paused inside a submodule, also for a person who only forced', async () => {
    const library = await newRepo('library')
    git(checkout, 'submodule', '--quiet', 'add', `file://${library}`, 'sub')
    git(checkout, 'commit', '-qm', 'add sub')
    pauseRebase(join(checkout, 'sub'), 'file.txt')
    for (const removal of [
      () => remove(PERSON),
      () => forkWithPersonNestedRepoWaiver(PERSON, () => remove(PERSON))
    ]) {
      expect(await refusalOf(removal())).toMatch(/sub \(a paused rebase with edits Git set aside/)
    }
    expect(existsSync(join(checkout, 'sub', '.git'))).toBe(true)
  })
})

// Each case runs dozens of real git processes, slow when other test files run beside it.
describe('cleanup of a workspace with a paused operation', { timeout: 30_000 }, () => {
  it.each([
    ['rebase', (path: string) => pauseRebase(path, 'file.txt')],
    ['bisect', (path: string) => git(path, 'bisect', 'start')]
  ] as const)('keeps it and names the %s', async (operation, pause) => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { worktreePath, outcome } = await runCleanupScenario({
      branch: `bot-paused-${operation}`,
      pr: makePR({}),
      trigger: 'run-now',
      rules: getDefaultWorkspaceCleanupRules(),
      beforeCleanup: (paths) => void pause(paths.worktreePath)
    })
    expect(outcome).toMatchObject({ outcome: 'kept', keepCause: 'uncommitted-changes' })
    expect(
      formatWorkspaceCleanupKeepCause(
        'uncommitted-changes',
        undefined,
        undefined,
        outcome.pausedOperation
      )
    ).toContain(`a paused ${operation}`)
    expect(existsSync(worktreePath)).toBe(true)
  })
})
