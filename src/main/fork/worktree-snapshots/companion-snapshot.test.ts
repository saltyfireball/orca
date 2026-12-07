// BAD-1544: removing a multi-repo workspace snapshots each companion checkout before git deletes it.
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { cleanupStoredWorktreeCompanions } from '../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { materializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder'
import {
  installForkWorktreeSnapshots,
  listForkWorktreeSnapshots,
  restoreForkWorktreeSnapshot
} from './worktree-snapshot-service'

const posix = process.platform !== 'win32'
let root: string
let webRepo: string
let taskRoot: string
let members: TaskFolderMemberCheckout[]

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function initRepo(path: string): void {
  git(path, ['init', '-q', '-b', 'main'])
  git(path, ['config', 'user.email', 'test@example.com'])
  git(path, ['config', 'user.name', 'Test'])
  git(path, ['commit', '-q', '--allow-empty', '-m', 'init'])
}

function meta(): WorktreeMeta {
  return {
    displayName: 'feat-billing',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    taskFolderRoot: taskRoot,
    taskFolderMembers: members
  }
}

const metaStore = {
  getWorktreeMetaForHost: (): WorktreeMeta => meta(),
  setWorktreeMeta: (_target: unknown, updates: Partial<WorktreeMeta>): WorktreeMeta => {
    members = updates.taskFolderMembers ?? members
    return meta()
  }
}

function repoRow(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: '#000000', addedAt: 0 }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  )
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-companion-snapshot-'))
  const parent = join(root, 'platform')
  const apiRepo = join(parent, 'api')
  webRepo = join(parent, 'web')
  await mkdir(apiRepo, { recursive: true })
  await mkdir(webRepo, { recursive: true })
  initRepo(apiRepo)
  initRepo(webRepo)
  taskRoot = join(root, 'tasks', 'feat-billing')
  const materialized = await materializePlainFolderTaskFolder({
    plan: {
      projectId: 'project-acme',
      anchor: {
        memberId: 'member-anchor',
        displayName: 'platform',
        kind: 'folder',
        sourcePath: parent,
        segment: 'platform'
      },
      companions: [
        {
          memberId: 'member-api',
          displayName: 'api',
          kind: 'git',
          sourcePath: apiRepo,
          segment: 'api'
        },
        {
          memberId: 'member-web',
          displayName: 'web',
          kind: 'git',
          sourcePath: webRepo,
          segment: 'web'
        }
      ]
    },
    taskRootPath: taskRoot,
    branchName: 'feat/billing'
  })
  members = materialized.members
  // The second repository holds uncommitted and untracked work.
  await writeFile(join(taskRoot, 'web', 'draft.txt'), 'work nobody committed\n')
  installForkWorktreeSnapshots({ getSettings: () => ({}) })
})

afterEach(async () => {
  await chmod(join(webRepo, '.git', 'objects'), 0o755).catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(!posix)('companion checkouts on removal', () => {
  it('a forced removal leaves a snapshot that orca worktree snapshots lists and restore brings back', async () => {
    await cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
      force: true,
      deleteBranch: true
    })
    expect(await exists(join(taskRoot, 'web'))).toBe(false)

    const store = { getRepos: () => [repoRow('web', webRepo)] }
    const { snapshots } = await listForkWorktreeSnapshots(store)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0].path).toBe(join(taskRoot, 'web'))

    const target = join(root, 'restored-web')
    await restoreForkWorktreeSnapshot(store, { id: snapshots[0].id, path: target })
    expect(await readFile(join(target, 'draft.txt'), 'utf8')).toBe('work nobody committed\n')
  })

  it('a companion bound to a disk path is listed and restored with --repo and its path', async () => {
    await cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
      force: true,
      deleteBranch: true
    })
    const store = { getRepos: () => [] }
    const { snapshots } = await listForkWorktreeSnapshots(store, webRepo)
    expect(snapshots).toHaveLength(1)
    const target = join(root, 'restored-web')
    await restoreForkWorktreeSnapshot(store, { id: snapshots[0].id, repo: webRepo, path: target })
    expect(await readFile(join(target, 'draft.txt'), 'utf8')).toBe('work nobody committed\n')
  })

  it('a forced removal outside the window stops when the snapshot fails and says why', async () => {
    await chmod(join(webRepo, '.git', 'objects'), 0o555)
    await expect(
      cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
        force: true,
        deleteBranch: true
      })
    ).rejects.toThrow(/web.*Could not snapshot .*web.*Force the delete from the Orca window/s)
    expect(await readFile(join(taskRoot, 'web', 'draft.txt'), 'utf8')).toBe(
      'work nobody committed\n'
    )
    expect(members.map((member) => member.displayName)).toEqual(['web'])
  })

  it("the window's forced removal goes on without a snapshot when it fails", async () => {
    await chmod(join(webRepo, '.git', 'objects'), 0o555)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
      force: true,
      deleteBranch: true,
      forkPersonForce: true
    })
    expect(await exists(join(taskRoot, 'web'))).toBe(false)
  })
})
