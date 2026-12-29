// BAD-1782: a workspace cleanup pass removes a checkout through runtime.removeManagedWorktree, never
// forced (deleteCheckedWorkspace in workspace-cleanup-checked-deletion.ts; an archive goes through
// the same call), so the fork's snapshot before removal (BAD-677) runs for it as for any removal.
// A real repository and checkout with an unpushed commit, the real runtime removal with the options
// a cleanup pass passes, and the real snapshot service: a snapshot ref is left in the repository.
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'
import { installForkWorktreeSnapshots } from './worktree-snapshot-service'

installRealWorkerThreadChildProcesses()

it('snapshots a checkout a cleanup pass removes, before Git deletes it', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-cleanup-snapshot-')))
  const repoPath = join(scratch, 'repo')
  const path = join(scratch, 'checkout')
  const git = async (args: string[], cwd = repoPath) => {
    const result = await runProcess({ program: 'git', args, cwd })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout
  }
  const commit = ['-c', 'user.name=Orca', '-c', 'user.email=test@example.invalid', 'commit']
  try {
    await mkdir(repoPath)
    await git(['init', '-q', '-b', 'main'])
    await git([...commit, '--allow-empty', '-qm', 'seed'])
    await git(['worktree', 'add', '-qb', 'feature', path])
    // Work only this checkout holds: a commit on its branch that is pushed nowhere.
    await writeFile(join(path, 'notes.txt'), 'made-up work\n')
    await git(['add', 'notes.txt'], path)
    await git([...commit, '-qm', 'unpushed work'], path)
    const canonicalPath = (await listWorktreesStrict(repoPath))[1]!.path
    const repo = { id: 'owner', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 1 }
    const recordsDir = join(scratch, 'records')
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getProjects: () => [],
      getProjectHostSetups: () => [],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      removeWorktreeMeta: () => {},
      setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
    })
    installForkWorktreeSnapshots({ getSettings: () => ({}) })
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
      terminals: [],
      totalCount: 0,
      truncated: false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teardown of a worktree with no sessions only lists the provider's processes.
    const provider = { listProcesses: async () => [] } as unknown as IPtyProvider
    vi.spyOn(runtime.parts.host, 'getLocalProvider').mockReturnValue(provider)
    expect(await git(['for-each-ref', 'refs/orca/snapshots'])).toBe('')

    // What deleteCheckedWorkspace passes: never forced, waiting for the removal to finish.
    await runtime.parts.workspaces.removeManagedWorktree(`path:${canonicalPath}`, {
      waitForBackgroundRemoval: true,
      beforePtyStop: async () => {}
    })

    expect((await listWorktreesStrict(repoPath)).map((w) => w.path)).not.toContain(canonicalPath)
    const snapshots = await git(['for-each-ref', '--format=%(refname)', 'refs/orca/snapshots'])
    expect(snapshots.trim().split('\n').filter(Boolean)).toHaveLength(1)
  } finally {
    installForkWorktreeSnapshots({ getSettings: () => ({ forkWorktreeSnapshots: false }) })
    await removeTree(scratch)
  }
})
