// BAD-1720 (FORK.md): a worker start's checkout, and a move's target, run no hook and no filter
// program the repository's own config names unless the person trusts the project; a trusted project
// and a person's create run them as before. The real runtime create, real git.
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { WorktreeCreate } from '../../../shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../../runtime/rpc/methods/workspaces/worktree-create-args'
import { createWorkerWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import { withFlatStores } from '../flat-runtime.test-fixture'
import { git, programsProject } from './repo-programs-off.test-support'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

const project = (trusted: boolean) => programsProject(roots, trusted)

async function workerStart(p: ReturnType<typeof project>): Promise<string> {
  const { worktree } = await createWorkerWorktree({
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
  })
  return worktree.path
}

async function moveTarget(p: ReturnType<typeof project>): Promise<string> {
  git(p.repo.path, 'branch', 'moved')
  const params = WorktreeCreate.parse({
    repo: `id:${p.repo.id}`,
    name: 'moved',
    baseBranch: 'moved',
    branchNameOverride: 'moved',
    branchIntent: 'create-new',
    setupDecision: 'skip',
    forkRepoProgramsOff: true
  })
  const { worktree } = await p.runtime.parts.workspaceCreation.createManagedWorktree(
    buildManagedWorktreeCreateArgs(params, {})
  )
  return worktree.path
}

describe('an agent create in an untrusted project runs no repository program (BAD-1720)', () => {
  it('a worker start runs no post-checkout hook and no smudge filter, and writes the file as stored', async () => {
    const p = project(false)
    const path = await workerStart(p)
    expect(p.ran()).toEqual([])
    expect(p.content(path)).toBe('stored\n')
    expect(git(path, 'status', '--porcelain')).toBe('')
  }, 60_000)

  it("a move's target create runs neither", async () => {
    const p = project(false)
    const path = await moveTarget(p)
    expect(p.ran()).toEqual([])
    expect(p.content(path)).toBe('stored\n')
  }, 60_000)

  it('a trusted project runs both as before', async () => {
    const p = project(true)
    const path = await workerStart(p)
    expect(p.ran()).toEqual(['smudge', 'hook'])
    expect(p.content(path)).toBe('SMUDGED\n')
  }, 60_000)

  it("a person's create in an untrusted project runs both as before", async () => {
    const p = project(false)
    const { worktree } = await p.runtime.parts.workspaceCreation.createManagedWorktree({
      repoSelector: `id:${p.repo.id}`,
      name: 'by-hand',
      baseBranch: 'main',
      setupDecision: 'skip'
    })
    expect(p.ran()).toEqual(['smudge', 'hook'])
    expect(p.content(worktree.path)).toBe('SMUDGED\n')
  }, 60_000)
})
