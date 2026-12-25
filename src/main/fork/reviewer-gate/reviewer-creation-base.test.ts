// BAD-1547: Orca records the commit it created a workspace's branch from in its own workspace record,
// and the review reads its base from there. Through the runtime's real metadata step for a new
// worktree (materializeRuntimeLocalWorktree), a store that keeps what it is given, and the reviewer
// gate's real workspace lookup (resolveGateWorkspace) over a real git checkout.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { materializeRuntimeLocalWorktree } from '../../runtime/workspaces/creation/runtime-local-worktree-materialization'
import { resolveGateWorkspace } from '../completion-contract/gate-workspace'
import { localCheckRunner } from '../completion-contract/check-runner'
import { readReviewBase } from './reviewer-run'
import { stripOrcaProvenanceMetaUpdates } from '../../workspaces/removal/worktree-removal-safety'

const folders: string[] = []
afterEach(() => {
  for (const dir of folders.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
}

/** A repository whose fork/main is one commit, with a worktree Orca made from it on a new branch. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'review-creation-base-'))
  folders.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
  git(repoPath, 'config', 'user.name', 'Test')
  git(repoPath, 'config', 'user.email', 'test@example.test')
  git(repoPath, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(repoPath, 'calc.py'), 'def add(a, b):\n    return a + b\n')
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-q', '-m', 'start')
  git(repoPath, 'update-ref', 'refs/remotes/fork/main', 'HEAD')
  const base = git(repoPath, 'rev-parse', 'HEAD')
  const path = join(root, 'work')
  git(repoPath, 'worktree', 'add', '-q', '-b', 'team/task', path, 'fork/main')
  return { repoPath, path, base }
}

function memoryStore(repo: Repo) {
  const metas = new Map<string, WorktreeMeta>()
  return {
    metas,
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getRepos: () => [repo],
    getProjects: () => [],
    getProjectHostSetups: () => [],
    getWorktreeMetaForHost: (id: string, hostId: string) =>
      hostId === 'local' ? metas.get(id) : undefined,
    setWorktreeMeta: (target: { id: string }, meta: Partial<WorktreeMeta>) => {
      const next = { ...metas.get(target.id), ...meta } as WorktreeMeta
      metas.set(target.id, next)
      return next
    }
  }
}

async function create(existingBranch: boolean) {
  const { repoPath, path, base } = repository()
  const repo: Repo = {
    id: 'repo_1',
    path: repoPath,
    displayName: 'Repo',
    badgeColor: '',
    addedAt: 0,
    // BAD-1589: an existing branch's base is its merge base with the project's base ref.
    ...(existingBranch ? { worktreeBaseRef: 'fork/main' } : {})
  }
  if (existingBranch) {
    // The branch already has work of its own when Orca opens it.
    writeFileSync(join(path, 'calc.py'), 'def add(a, b):\n    return a + b + 0\n')
    git(path, '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'earlier work')
  }
  const store = memoryStore(repo)
  const timing = {
    time: <T>(_name: string, run: () => Promise<T>) => run(),
    timeSync: <T>(_name: string, run: () => T) => run()
  }
  const created = {
    path,
    head: git(path, 'rev-parse', 'HEAD'),
    branch: 'refs/heads/team/task',
    isBare: false,
    isMainWorktree: false
  }
  await materializeRuntimeLocalWorktree({
    request: { repoSelector: repo.id, name: 'task' },
    repo,
    store: store as never,
    settings: {} as never,
    created,
    remoteTrackingBase: null,
    sparseDirectories: [],
    checkoutExistingBranch: existingBranch,
    baseBranch: 'fork/main',
    branchName: 'team/task',
    effectiveRequestedName: 'task',
    displayNameKind: undefined,
    effectiveSanitizedName: 'task',
    localWorktreeGitOptions: {},
    onMetadataPersisted: () => undefined,
    timing: timing as never
  })
  const worktreeId = `${repo.id}::${path}`
  const resolved = await resolveGateWorkspace(
    {
      resolveRuntimeFileTarget: async () => ({
        worktree: { repoId: repo.id, path, git: { branch: 'refs/heads/team/task' } },
        executionHostId: 'local'
      }),
      store: () => store as never
    },
    worktreeId
  )
  return { path, base, store, worktreeId, resolved }
}

describe.skipIf(process.platform === 'win32')(
  'the base Orca records at creation (BAD-1547)',
  () => {
    it('is kept in the workspace record and is the base of the review, whatever the checkout says', async () => {
      const { path, base, store, worktreeId, resolved } = await create(false)
      expect(store.metas.get(worktreeId)?.forkCreationBase).toEqual({ ref: 'fork/main', sha: base })
      expect(resolved?.creationBase).toEqual({ ref: 'fork/main', sha: base })
      // The worker commits, makes its own branch, and points every checkout record at its head.
      writeFileSync(join(path, 'calc.py'), 'def add(a, b):\n    return b + a\n')
      git(path, '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'work')
      git(path, 'checkout', '-q', '-b', 'own-name')
      git(path, 'config', 'branch.own-name.base', 'HEAD')
      git(path, 'config', 'branch.team/task.base', 'HEAD')
      const read = await readReviewBase({
        target: resolved!.target,
        git: true,
        runner: localCheckRunner,
        creationBase: resolved!.creationBase
      })
      expect(read).toEqual({ base: { ref: 'fork/main', sha: base }, recorded: true, problem: null })
    })

    it("records a checkout of an existing branch at its merge base with the project's base ref (BAD-1589)", async () => {
      const { base, store, worktreeId, resolved } = await create(true)
      expect(store.metas.get(worktreeId)?.forkCreationBase).toEqual({ ref: 'fork/main', sha: base })
      expect(resolved?.creationBase).toEqual({ ref: 'fork/main', sha: base })
    })
  }
)

describe('the record is not writable through metadata updates (BAD-1547)', () => {
  it('drops forkCreationBase from what the window or the CLI asks to update', () => {
    const update = {
      comment: 'notes',
      forkCreationBase: { ref: 'fork/main', sha: 'a'.repeat(40) }
    } as Partial<WorktreeMeta>
    expect(stripOrcaProvenanceMetaUpdates(update)).toEqual({ comment: 'notes' })
  })
})
