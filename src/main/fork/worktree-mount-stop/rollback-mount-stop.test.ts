// BAD-2083: the rollbacks of a checkout Orca just made, the discard of a prepared one and the
// orphaned-folder cleanup stop at a mount. Real git over a made-up mount table; nothing is mounted.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { discardPreparedWorktree } from '../../git/worktrees/creation/worktree-preparation-discard'
import { materializeCompanionMembersForWorktree } from '../../runtime/workspaces/task-folder/project-worktree-companion-members'
import { cleanupLocalOrphanedWorktreeDirectory } from '../../workspaces/removal/local-orphaned-worktree-cleanup'
import {
  createWorktreeSnapshot,
  listWorktreeSnapshots,
  restoreWorktreeSnapshot,
  type SnapshotGit
} from '../worktree-snapshots/worktree-snapshot-git'
import { madeUpMounts } from './made-up-mounts.test-fixture'
import type * as MountStop from './worktree-mount-stop'

vi.mock('./worktree-mount-stop', async (importOriginal) =>
  (await import('./made-up-mounts.test-fixture')).overMadeUpMounts(
    await importOriginal<typeof MountStop>()
  )
)

let root: string
let repo: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' })
}

async function initRepo(name: string): Promise<string> {
  const path = join(root, name)
  await mkdir(path)
  git(path, 'init', '-q', '-b', 'main')
  git(path, 'config', 'user.email', 'mount@example.invalid')
  git(path, 'config', 'user.name', 'Mount Stop')
  git(path, 'config', 'commit.gpgsign', 'false')
  await writeFile(join(path, '.gitignore'), 'data/\n')
  git(path, 'add', '-A')
  git(path, 'commit', '-qm', 'seed')
  // Stands in for a hook that mounts a disk: each new checkout gets data/precious.txt.
  const hooks = join(root, `${name}-hooks`)
  await mkdir(hooks)
  await writeFile(
    join(hooks, 'post-checkout'),
    '#!/bin/sh\nmkdir -p data\necho "lives on another disk" > data/precious.txt\n'
  )
  await chmod(join(hooks, 'post-checkout'), 0o755)
  git(path, 'config', 'core.hooksPath', hooks)
  return path
}

const precious = (checkout: string) => existsSync(join(checkout, 'data', 'precious.txt'))

beforeEach(async () => {
  madeUpMounts.points = []
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-rollback-mount-')))
  repo = await initRepo('repo')
})

afterEach(async () => {
  await removeTree(root)
})

describe.skipIf(process.platform === 'win32')('deletes beside the workspace delete', () => {
  it.each([true, false])('a failed multi-repo create, mount inside: %s', async (mounted) => {
    const web = await initRepo('web')
    const docs = await initRepo('docs')
    const taskRoot = join(root, 'task')
    const anchor = join(taskRoot, 'repo')
    git(repo, 'worktree', 'add', '-q', '-b', 'feat/x', anchor)
    const checkout = join(taskRoot, 'web')
    madeUpMounts.points = mounted ? ['/', join(checkout, 'data')] : ['/']
    const member = (id: string, sourcePath: string) => ({
      memberId: id,
      displayName: id,
      kind: 'git' as const,
      sourcePath,
      segment: id
    })

    await expect(
      materializeCompanionMembersForWorktree({
        plan: {
          projectId: 'demo',
          anchor: member('repo', repo),
          companions: [member('web', web), member('docs', docs)]
        },
        taskRootPath: taskRoot,
        anchorCheckoutPath: anchor,
        branchName: 'feat/x',
        memberBaseBranches: { docs: 'no-such-branch' }
      })
    ).rejects.toThrow('no-such-branch')
    expect(precious(checkout)).toBe(mounted)
    expect(existsSync(checkout)).toBe(mounted)
  })

  it.each([true, false])('a failed snapshot restore, mount inside: %s', async (mounted) => {
    const run: SnapshotGit = async (args, options) =>
      execFileSync('git', args, {
        cwd: options.cwd,
        encoding: 'utf8',
        input: options.stdin ?? '',
        env: { ...process.env, ...options.env }
      })
    const checkout = join(root, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', checkout)
    await writeFile(join(checkout, 'draft.txt'), 'draft\n')
    await createWorktreeSnapshot(run, checkout, 1_000)
    git(repo, 'worktree', 'remove', '--force', checkout)
    const [snapshot] = await listWorktreeSnapshots(run, { id: 'r', name: 'r', path: repo }, 14)
    madeUpMounts.points = mounted ? ['/', join(checkout, 'data')] : ['/']

    const failingReset: SnapshotGit = (args, options) =>
      args.includes('reset') ? Promise.reject(new Error('reset failed')) : run(args, options)
    await expect(restoreWorktreeSnapshot(failingReset, repo, snapshot, checkout)).rejects.toThrow(
      'reset failed'
    )
    expect(precious(checkout)).toBe(mounted)
    expect(existsSync(checkout)).toBe(mounted)
  })

  it('a prepared checkout with a mount inside is not discarded until it is gone', async () => {
    const checkout = join(root, 'prepared')
    git(repo, 'worktree', 'add', '-q', '--detach', checkout)
    const point = join(checkout, 'data')
    madeUpMounts.points = ['/', point]
    await expect(discardPreparedWorktree(repo, checkout)).rejects.toThrow(
      `something is mounted inside it (${point})`
    )
    expect(precious(checkout)).toBe(true)

    madeUpMounts.points = ['/']
    expect(await discardPreparedWorktree(repo, checkout)).toBe('removed')
    expect(existsSync(checkout)).toBe(false)
  })

  it.each([
    { how: 'moved to the trash', options: {} },
    { how: 'deleted in place', options: { wslDistro: 'Ubuntu' } }
  ])('an orphaned folder $how: the refusal names the mount', async ({ options }) => {
    const checkout = join(root, 'orphan')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', checkout)
    const marker = await readFile(join(checkout, '.git'), 'utf8')
    git(repo, 'worktree', 'remove', '--force', checkout)
    await mkdir(join(checkout, 'data'), { recursive: true })
    await writeFile(join(checkout, '.git'), marker)
    await writeFile(join(checkout, 'data', 'precious.txt'), 'lives on another disk\n')
    const point = join(checkout, 'data')
    const clean = () =>
      cleanupLocalOrphanedWorktreeDirectory(repo, checkout, options, async () => {})

    madeUpMounts.points = ['/', point]
    await expect(clean()).rejects.toThrow(`something is mounted inside it (${point})`)
    madeUpMounts.points = null
    await expect(clean()).rejects.toThrow('could not read the mount table')
    expect(precious(checkout)).toBe(true)

    madeUpMounts.points = ['/']
    await clean()
    expect(existsSync(checkout)).toBe(false)
  })
})
