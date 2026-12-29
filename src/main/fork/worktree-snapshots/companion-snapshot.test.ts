// BAD-1544: removing a multi-repo workspace snapshots each companion checkout before git deletes it.
// BAD-2077: a companion with a disk mounted inside is kept.
// BAD-2127: so is one whose drive is not connected.
import { execFileSync } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { cleanupStoredWorktreeCompanions } from '../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { materializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder'
import { assertCompanionMembersCleanForRemoval } from '../../runtime/workspaces/task-folder/companion-removal-preflight'
import type * as MissingDrive from '../lost-work/lost-work-missing-drive'
import type * as MountStop from '../worktree-mount-stop/worktree-mount-stop'
import {
  installForkWorktreeSnapshots,
  listForkWorktreeSnapshots,
  restoreForkWorktreeSnapshot
} from './worktree-snapshot-service'

// The real check over a made-up mount table; nothing is mounted here.
const mountTable = vi.hoisted(() => ({ read: async (): Promise<string[]> => [] }))
vi.mock('../worktree-mount-stop/worktree-mount-stop', async (importOriginal) => {
  const real = await importOriginal<typeof MountStop>()
  return {
    ...real,
    forkRefuseMountsBelow: (root: string) =>
      real.forkRefuseMountsBelow(root, {
        platform: 'linux',
        realpath: (path) => realpath(path),
        hostMounts: () => mountTable.read(),
        wslRealpath: async (_distro, path) => path,
        wslMounts: async () => []
      })
  }
})

// BAD-2127: the real drive check, with one test folder standing for a drive under /mnt.
const drive = vi.hoisted(() => ({ folder: '' }))
vi.mock('../lost-work/lost-work-missing-drive', async (importOriginal) => {
  const real = await importOriginal<typeof MissingDrive>()
  return {
    ...real,
    missingPathDrive: (path: string) =>
      drive.folder && path.startsWith(drive.folder)
        ? real.missingPathDrive(path.replace(drive.folder, '/mnt/made-up-drive/checkout'), {
            platform: 'linux',
            hostMounts: async () => ['/'],
            fstab: async () => ''
          })
        : real.missingPathDrive(path)
  }
})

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
  mountTable.read = async () => []
  drive.folder = ''
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-companion-snapshot-')))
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
    await restoreForkWorktreeSnapshot(
      store,
      { id: snapshots[0].id, path: target },
      (_repo, restore) => restore()
    )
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
    await restoreForkWorktreeSnapshot(
      store,
      { id: snapshots[0].id, repo: webRepo, path: target },
      (_repo, restore) => restore()
    )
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

  it.each([
    { how: 'plain', options: {} },
    { how: 'forced', options: { force: true } },
    { how: 'forced from the window', options: { force: true, forkPersonForce: true } }
  ])(
    'a $how removal keeps a companion with a mount inside and removes the others',
    async ({ options }) => {
      // Ignored, so a plain git worktree remove would delete it too.
      await writeFile(join(webRepo, '.git', 'info', 'exclude'), 'data/\n')
      await rm(join(taskRoot, 'web', 'draft.txt'))
      const mounted = join(taskRoot, 'web', 'data')
      await mkdir(mounted)
      await writeFile(join(mounted, 'precious.txt'), 'lives on another disk\n')
      mountTable.read = async () => ['/', mounted]

      const remove = () =>
        cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
          deleteBranch: true,
          ...options
        })
      const refusal = await remove().then(
        () => 'deleted',
        (error: Error) => error.message
      )
      expect(await readFile(join(mounted, 'precious.txt'), 'utf8').catch(() => 'emptied')).toBe(
        'lives on another disk\n'
      )
      expect(refusal).toContain('Failed to remove companion checkouts: web (')
      expect(refusal).toContain(`something is mounted inside it (${mounted})`)
      expect(await exists(join(taskRoot, 'api'))).toBe(false)
      expect(members.map((member) => member.displayName)).toEqual(['web'])
      expect(git(webRepo, ['branch', '--list', 'feat/billing'])).toContain('feat/billing')

      mountTable.read = async () => ['/']
      await remove()
      expect(await exists(join(taskRoot, 'web'))).toBe(false)
    }
  )

  it.each([
    { how: 'forced', options: { force: true } },
    { how: 'forced from the window', options: { force: true, forkPersonForce: true } }
  ])('a $how removal keeps a companion whose drive is not connected', async ({ options }) => {
    const web = join(taskRoot, 'web')
    git(web, ['add', 'draft.txt'])
    await rename(web, join(root, 'unplugged'))
    drive.folder = web
    const remove = () =>
      cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
        deleteBranch: true,
        ...options
      })
    // The check callers run before they stop or delete anything.
    await expect(
      assertCompanionMembersCleanForRemoval({ members, anchorCheckoutPath: '', force: true })
    ).rejects.toThrow('nothing is mounted at /mnt/made-up-drive')
    await expect(remove()).rejects.toThrow(
      /Failed to remove companion checkouts: web .*nothing is mounted at \/mnt\/made-up-drive/
    )
    expect(git(webRepo, ['worktree', 'list'])).toContain(web)
    expect(members.map((member) => member.displayName)).toEqual(['web'])

    await rename(join(root, 'unplugged'), web)
    expect(git(web, ['status', '--porcelain'])).toBe('A  draft.txt')
    await remove()
    expect(await exists(web)).toBe(false)
  })

  it('a forced removal drops a companion that was really deleted, or whose record was forgotten', async () => {
    const web = join(taskRoot, 'web')
    await rm(web, { recursive: true })
    await cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
      force: true
    })
    expect(git(webRepo, ['worktree', 'list'])).not.toContain(web)

    // Its drive is gone for good and Lost work forgot the record: the workspace can be deleted.
    drive.folder = web
    await assertCompanionMembersCleanForRemoval({ members, anchorCheckoutPath: '', force: true })
  })

  it('a forced removal keeps every companion when the mount table cannot be read', async () => {
    mountTable.read = async () => {
      throw new Error('no table')
    }
    await expect(
      cleanupStoredWorktreeCompanions(metaStore, 'repo-platform::feat-billing', '', {
        force: true,
        forkPersonForce: true
      })
    ).rejects.toThrow(/could not read the mount table/)
    expect(await exists(join(taskRoot, 'api'))).toBe(true)
    expect(await exists(join(taskRoot, 'web'))).toBe(true)
  })
})
