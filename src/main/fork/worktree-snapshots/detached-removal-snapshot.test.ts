// BAD-2110: a removed detached worktree's commits outlive the snapshot taken before the removal.
// The real removal, snapshot and prune code over real git.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { readWorkerArchiveLanding } from '../worker-archive/worker-archive-git'
import { preserveDetachedHeadBeforeWorktreeRemoval } from '../../git/worktrees/removal/detached-worktree-head-preservation'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import {
  preserveStagedWorktreeDetachedHead,
  removeMissingWorktreeRegistration
} from '../../git/worktrees/removal/missing-worktree-registration-removal'
import {
  createWorktreeSnapshot,
  listWorktreeSnapshots,
  pruneWorktreeSnapshots,
  type SnapshotGit
} from './worktree-snapshot-git'
import { installForkWorktreeSnapshots } from './worktree-snapshot-service'

const RETENTION_DAYS = 14

let root: string
let repo: string
let checkout: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

const run: SnapshotGit = async (args, options) =>
  execFileSync('git', args, {
    cwd: options.cwd,
    encoding: 'utf8',
    input: options.stdin ?? '',
    env: { ...process.env, ...options.env }
  })

const snapshots = () =>
  listWorktreeSnapshots(run, { id: 'r', name: 'r', path: repo }, RETENTION_DAYS)

const branches = () => git(repo, 'branch', '--format=%(refname:short)').split('\n')

/** The snapshot's own prune after its retention, then a gc that keeps nothing unreferenced. */
async function expireSnapshots(): Promise<void> {
  const later = Math.max(0, ...(await snapshots()).map((snapshot) => snapshot.expiresAt))
  await pruneWorktreeSnapshots(run, { id: 'r', name: 'r', path: repo }, RETENTION_DAYS, later)
  expect(await snapshots()).toEqual([])
  git(repo, 'reflog', 'expire', '--expire=now', '--all')
  git(repo, 'gc', '--quiet', '--prune=now')
}

beforeEach(async () => {
  installForkWorktreeSnapshots({
    getSettings: () => ({ forkWorktreeSnapshots: true, forkWorktreeSnapshotRetentionDays: 14 })
  })
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-detached-snapshot-')))
  repo = join(root, 'repo')
  checkout = join(root, 'scratch')
  await mkdir(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'snapshot@example.invalid')
  git(repo, 'config', 'user.name', 'Detached Snapshot')
  git(repo, 'config', 'commit.gpgsign', 'false')
  git(repo, 'config', 'gc.auto', '0')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'seed')
  git(repo, 'worktree', 'add', '-q', '--detach', checkout)
  await writeFile(join(checkout, 'work.txt'), 'work\n')
  git(checkout, 'add', 'work.txt')
  git(checkout, 'commit', '-qm', 'work')
  // Uncommitted work, so a snapshot is taken in every case.
  await writeFile(join(checkout, 'draft.txt'), 'draft\n')
})

afterEach(async () => {
  installForkWorktreeSnapshots({ getSettings: () => ({ forkWorktreeSnapshots: false }) })
  await removeTree(root)
})

// Each case runs dozens of real git processes and a gc, slow when other test files run beside it.
describe('removing a detached worktree that was snapshotted', { timeout: 30_000 }, () => {
  it('keeps commits on no branch after the snapshot expired', async () => {
    const head = git(checkout, 'rev-parse', 'HEAD')
    const result = await removeWorktree(repo, checkout, true)
    expect(existsSync(checkout)).toBe(false)
    expect(await snapshots()).toHaveLength(1)

    await expireSnapshots()
    expect(git(repo, 'show', `${head}:work.txt`)).toBe('work')
    expect(result.preservedBranch).toMatchObject({ head, reason: 'detached-commits' })
  })

  it('keeps them for a checkout whose folder is already gone', async () => {
    const head = git(checkout, 'rev-parse', 'HEAD')
    await createWorktreeSnapshot(run, checkout, 1_000)
    expect(await snapshots()).toHaveLength(1)
    await removeTree(checkout)
    await removeMissingWorktreeRegistration(repo, checkout, {
      beforeDisposeStaged: async (stagedDir) => {
        await preserveStagedWorktreeDetachedHead(
          stagedDir,
          repo,
          checkout,
          { branch: '', head },
          {}
        )
      }
    })
    await expireSnapshots()
    expect(git(repo, 'show', `${head}:work.txt`)).toBe('work')
  })

  it.each([
    ['a removal', false],
    ['a removal of a checkout whose folder is gone', true]
  ])('keeps them after %s when only a stash held them and it was dropped', async (_name, gone) => {
    const head = git(checkout, 'rev-parse', 'HEAD')
    await writeFile(join(checkout, 'work.txt'), 'edited\n')
    git(checkout, 'stash', 'push', '-q')
    if (gone) {
      await removeTree(checkout)
      await removeMissingWorktreeRegistration(repo, checkout, {
        beforeDisposeStaged: async (stagedDir) => {
          await preserveStagedWorktreeDetachedHead(
            stagedDir,
            repo,
            checkout,
            { branch: '', head },
            {}
          )
        }
      })
    } else {
      await removeWorktree(repo, checkout, true)
    }
    git(repo, 'stash', 'drop', '-q')
    await expireSnapshots()
    expect(git(repo, 'show', `${head}:work.txt`)).toBe('work')
    expect(branches()).toEqual([expect.stringMatching(/^detached-scratch-/), 'main'])
  })

  it('keeps them for a multi-repo companion, asked while git still lists its checkout', async () => {
    const head = git(checkout, 'rev-parse', 'HEAD')
    await writeFile(join(checkout, 'work.txt'), 'edited\n')
    git(checkout, 'stash', 'push', '-q')
    await preserveDetachedHeadBeforeWorktreeRemoval(repo, checkout, { head }, {})
    expect(branches()).toContain(`detached-scratch-${head.slice(0, 7)}`)
  })

  it('leaves no branch when worker archive removes one whose commit is on the remote base', async () => {
    const head = git(checkout, 'rev-parse', 'HEAD')
    git(repo, 'update-ref', 'refs/remotes/origin/main', head)
    git(repo, 'remote', 'add', 'origin', join(root, 'origin.git'))
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    // The base moved on, so it holds the commit without pointing at it.
    const next = git(repo, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', 'later')
    git(repo, 'update-ref', 'refs/remotes/origin/main', next)
    await removeTree(join(checkout, 'draft.txt'))
    expect(
      await readWorkerArchiveLanding(run, checkout, undefined, undefined, { gh: null })
    ).toMatchObject({
      dirtyFiles: 0,
      unlandedCommits: 0
    })
    // What the archive passes: the branch kept, and forced when leftovers were found.
    const result = await removeWorktree(repo, checkout, true, { deleteBranch: false })
    expect(result.preservedBranch).toBeUndefined()
    expect(branches()).toEqual(['main'])
  })

  it.each([
    ['base branch', 'refs/heads/main'],
    ['tag', 'refs/tags/kept'],
    ['remote branch', 'refs/remotes/origin/main']
  ])('makes no branch when a %s holds them', async (_name, ref) => {
    const head = git(checkout, 'rev-parse', 'HEAD')
    git(repo, 'update-ref', ref, head)
    const result = await removeWorktree(repo, checkout, true)
    expect(await snapshots()).toHaveLength(1)
    expect(result.preservedBranch).toBeUndefined()
    expect(branches()).toEqual(['main'])

    await expireSnapshots()
    expect(git(repo, 'show', `${head}:work.txt`)).toBe('work')
  })
})
