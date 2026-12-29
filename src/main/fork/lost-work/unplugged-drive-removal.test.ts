// BAD-2149: a delete by name keeps a workspace whose drive is only unplugged. The real runtime and
// window removals over real git; the checkout's folder stands for a drive under /mnt, moved away.
import { renameSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { classifyWorktreeForceDeleteReason } from '../../../shared/worktree/removal/removal'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RemoveManagedWorktreeOptions } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import { executeWorktreeRemoval } from '../../workspaces/removal/execution/execute-worktree-removal'
import type { WorktreeRemovalContext } from '../../workspaces/removal/execution/worktree-removal-request'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'
import { forkWithPersonNestedRepoWaiver } from '../nested-repo-work/nested-repo-waiver'
import type * as MissingDrive from './lost-work-missing-drive'

const drive = vi.hoisted(() => ({ folder: '', mounts: ['/'] }))
vi.mock('./lost-work-missing-drive', async (importOriginal) => {
  const real = await importOriginal<typeof MissingDrive>()
  return {
    ...real,
    missingPathDrive: (path: string) =>
      real.missingPathDrive(path.replace(drive.folder, '/mnt/made-up-drive/checkout'), {
        platform: 'linux',
        hostMounts: async () => drive.mounts,
        fstab: async () => ''
      })
  }
})

installRealWorkerThreadChildProcesses()

const FORCE = { force: true, allowUnverifiedPtyStop: true, forkDeleteNestedRepos: true }
const REFUSED = /nothing is mounted at \/mnt\/made-up-drive/

let scratch: string
let repoPath: string
let checkout: string
let store: ReturnType<typeof partialRuntimeStore>

async function git(cwd: string, ...args: string[]): Promise<string> {
  const identity = ['-c', 'user.name=Orca', '-c', 'user.email=test@example.invalid']
  const result = await runProcess({ program: 'git', args: [...identity, ...args], cwd })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-unplugged-removal-')))
  repoPath = join(scratch, 'repo')
  await mkdir(repoPath)
  await git(repoPath, 'init', '-q', '-b', 'main')
  await git(repoPath, 'commit', '-q', '--allow-empty', '-m', 'seed')
  await git(repoPath, 'worktree', 'add', '-qb', 'feature', join(scratch, 'checkout'))
  checkout = (await listWorktreesStrict(repoPath))[1]!.path
  drive.folder = checkout
  drive.mounts = ['/']
  await mkdir(join(scratch, 'records'))
  await loadWorktreeRemovalRecords(join(scratch, 'records'))
  const repo = { id: 'owner', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 1 }
  store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    removeWorktreeMeta: () => {},
    setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await removeTree(scratch)
})

function runtimeRemove(options: RemoveManagedWorktreeOptions): Promise<unknown> {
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

const stopped = vi.fn(async () => ({ stopped: 0 }))

function windowRemove(options: { force?: boolean; requireMissingCheckout?: boolean }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only members read by executeWorktreeRemoval.
  const context = {
    mainWindow: { isDestroyed: () => true },
    store: { ...store, getProjectHostSetups: () => [], getProfileStorageDirectory: () => scratch },
    runtime: {
      parts: {
        browser: { releaseRemovedWorktreeHostSessions: () => {} },
        commands: {
          acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
          closeFileWatchersForRemoval: async () => {}
        },
        ptyHost: { getPtyLivenessVerdict: () => null },
        stops: { stopTerminalsForWorktree: stopped },
        workspaces: { clearOptimisticReconcileToken: () => {} },
        workspaceRemoval: { publishWorktreeRemovalChange: () => {} }
      }
    }
  } as unknown as WorktreeRemovalContext
  const repo = store.getRepos()[0]!
  const worktreeId = `owner::${checkout}`
  return executeWorktreeRemoval(
    context,
    { worktreeId, skipArchive: true, ...options },
    repo,
    'owner',
    checkout,
    'local'
  )
}

const listed = async () => (await listWorktreesStrict(repoPath)).map(({ path }) => path)
const refusalOf = (removal: Promise<unknown>) =>
  removal.then(
    () => 'removed',
    (error: Error) => error.message
  )

describe.skipIf(process.platform === 'win32')('a delete by name of a missing checkout', () => {
  it('is refused and names the drive, by every door, and the checkout comes back whole', async () => {
    await writeFile(join(checkout, 'staged.txt'), 'only here\n')
    await git(checkout, 'add', 'staged.txt')
    renameSync(checkout, `${checkout}-unplugged`)

    for (const options of [
      {},
      { force: true },
      { force: true, allowUnverifiedPtyStop: true },
      { requireMissingCheckout: true }
    ]) {
      expect(await refusalOf(runtimeRemove(options)), JSON.stringify(options)).toMatch(REFUSED)
    }
    for (const options of [{}, { force: true }, { requireMissingCheckout: true }]) {
      const refusal = await refusalOf(windowRemove(options))
      expect(refusal, JSON.stringify(options)).toMatch(REFUSED)
      expect(classifyWorktreeForceDeleteReason(refusal, options.force)).toBe('nested-repos')
    }
    expect(stopped).not.toHaveBeenCalled()

    renameSync(`${checkout}-unplugged`, checkout)
    expect(await git(checkout, 'status', '--porcelain')).toBe('A  staged.txt\n')
    expect((await git(checkout, 'branch', '--show-current')).trim()).toBe('feature')
  })

  it('goes on for a person who saw the drive named', async () => {
    renameSync(checkout, `${checkout}-unplugged`)
    await forkWithPersonNestedRepoWaiver(FORCE, () => runtimeRemove(FORCE))
    expect(await listed()).not.toContain(checkout)
  })

  it.each([{}, { requireMissingCheckout: true }])(
    'removes one whose folder was really deleted (%o)',
    async (options) => {
      drive.mounts = ['/', '/mnt/made-up-drive']
      rmSync(checkout, { recursive: true })
      await runtimeRemove(options)
      expect(await listed()).not.toContain(checkout)
    }
  )
})
