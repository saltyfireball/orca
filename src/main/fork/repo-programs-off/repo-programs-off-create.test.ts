// BAD-1720 (FORK.md): a worker start's checkout, and a move's target, run no hook and no filter
// program the repository's own config names unless the person trusts the project; a trusted project
// and a person's create run them as before. The real runtime create, real git.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { WorktreeCreate } from '../../../shared/rpc-contract/workspaces/worktree-create-params'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { buildManagedWorktreeCreateArgs } from '../../runtime/rpc/methods/workspaces/worktree-create-args'
import { createWorkerWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function project(trusted: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-programs-off-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  git(root, 'init', '-q', '-b', 'main', 'repo')
  git(repoPath, 'config', 'user.name', 'Sample Person')
  git(repoPath, 'config', 'user.email', 'sample@example.invalid')
  writeFileSync(join(repoPath, '.gitattributes'), '*.dat filter=sample\n')
  writeFileSync(join(repoPath, 'a.dat'), 'stored\n')
  git(repoPath, 'add', '-A')
  git(repoPath, 'commit', '-qm', 'base')
  // Both written after the commit, as an agent in the main checkout could.
  const marker = join(root, 'marker')
  git(
    repoPath,
    'config',
    'filter.sample.smudge',
    `sh -c 'echo smudge >> "${marker}"; sed s/stored/SMUDGED/'`
  )
  const hook = join(repoPath, '.git', 'hooks', 'post-checkout')
  writeFileSync(hook, `#!/bin/sh\necho hook >> "${marker}"\n`)
  chmodSync(hook, 0o755)
  const repo = {
    id: 'repo-sample',
    path: repoPath,
    displayName: 'Sample',
    badgeColor: '',
    addedAt: 0,
    kind: 'git'
  }
  const settings = { workspaceDir: join(root, 'ws'), nestWorkspaces: false, branchPrefix: 'none' }
  const ui = trusted ? { trustedOrcaHooks: { [repo.id]: { all: true } } } : {}
  const known: Record<string, unknown> = {
    getSettings: () => settings,
    getRepos: () => [repo],
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getUI: () => ui,
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({}),
    setWorktreeMeta: (_id: string, meta: object) => ({ ...meta })
  }
  // The create reads more of the store than this test cares about: lists are empty, the rest unset.
  const store = new Proxy(known, {
    get: (target, key) =>
      typeof key === 'string' && key in target
        ? target[key]
        : /^get\w+s$/u.test(String(key))
          ? () => []
          : () => undefined
  })
  const runtime = new OrcaRuntimeService(store as never)
  const ran = (): string[] =>
    existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : []
  const content = (worktreePath: string): string =>
    readFileSync(join(worktreePath, 'a.dat'), 'utf8')
  return { root, repo, runtime, ran, content }
}

async function workerStart(p: ReturnType<typeof project>): Promise<string> {
  const { worktree } = await createWorkerWorktree({
    runtime: p.runtime,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation records only worker stages.
    db: { recordWorkerStage: () => {} } as never,
    dispatchId: 'ctx_sample',
    requestedWorktree: 'new-top-level',
    target: { repoSelector: `id:${p.repo.id}` },
    params: { name: 'worker-one', from: 'term_sample', setup: 'skip' },
    agent: 'claude',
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
  const { worktree } = await p.runtime.createManagedWorktree(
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
    const { worktree } = await p.runtime.createManagedWorktree({
      repoSelector: `id:${p.repo.id}`,
      name: 'by-hand',
      baseBranch: 'main',
      setupDecision: 'skip'
    })
    expect(p.ran()).toEqual(['smudge', 'hook'])
    expect(p.content(worktree.path)).toBe('SMUDGED\n')
  }, 60_000)
})
