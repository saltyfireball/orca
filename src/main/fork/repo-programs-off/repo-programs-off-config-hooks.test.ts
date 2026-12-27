// BAD-1790 (FORK.md): since Git 2.54 a repository's own config can name a hook (hook.NAME.event,
// hook.NAME.command), which git runs besides the hooks folder, so an empty core.hooksPath does not
// stop it. In the repo-programs-off scope every hook the checkout's config names is switched off by
// name; a trusted project runs it as before. The turn-checkpoint shadow never reads the project's
// config (GIT_DIR is Orca's own store), which the last case pins. Real git, skipped before 2.54.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { WorktreeCreate } from '../../../shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../../runtime/rpc/methods/workspaces/worktree-create-args'
import { createWorkerWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import { createTurnCheckpointService } from '../turn-checkpoints/turn-checkpoint-service'
import { readForkTurnCheckpointSettings } from '../../../shared/fork/turn-checkpoints'
import type { CheckpointGit } from '../turn-checkpoints/turn-checkpoint-shadow'
import { git, programsProject, type ProgramsProject } from './repo-programs-off.test-support'

const [major = 0, minor = 0] = (
  /(\d+)\.(\d+)/u.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) ?? []
)
  .slice(1)
  .map(Number)
const configHooks = major > 2 || (major === 2 && minor >= 54)

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

/** The project with a config hook on every event a create or checkpoint can fire, written after the base. */
function hooked(
  trusted: boolean
): ProgramsProject & { hookRan: () => boolean; clearHookMark: () => void } {
  const p = programsProject(roots, trusted)
  const mark = join(p.root, 'config-hook-ran')
  for (const event of ['post-checkout', 'reference-transaction', 'post-index-change']) {
    git(p.repo.path, 'config', '--add', 'hook.sample.event', event)
  }
  git(p.repo.path, 'config', 'hook.sample.command', `echo ran >> "${mark}"`)
  // A name with a dot, and an explicit enable, are switched off all the same.
  git(p.repo.path, 'config', 'hook.with.dot.event', 'post-checkout')
  git(p.repo.path, 'config', 'hook.with.dot.command', `echo ran >> "${mark}"`)
  git(p.repo.path, 'config', 'hook.with.dot.enabled', 'true')
  return {
    ...p,
    hookRan: () => existsSync(mark) && readFileSync(mark, 'utf8').trim() !== '',
    clearHookMark: () => writeFileSync(mark, '')
  }
}

async function workerStart(p: ProgramsProject): Promise<string> {
  const { worktree } = await createWorkerWorktree({
    runtime: p.runtime,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation records only worker stages.
    db: { workerStages: { recordWorkerStage: () => {} } } as never,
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

describe.runIf(configHooks)('config hooks with repository programs off (BAD-1790)', () => {
  it("an untrusted project's worker start runs no hook its config names", async () => {
    const p = hooked(false)
    const path = await workerStart(p)
    expect(p.hookRan()).toBe(false)
    expect(p.ran()).toEqual([])
    expect(git(path, 'status', '--porcelain')).toBe('')
  }, 60_000)

  it("a move's target create runs none", async () => {
    const p = hooked(false)
    git(p.repo.path, 'branch', 'moved')
    // The fixture's own branch fires reference-transaction in the project's git; only the create counts.
    p.clearHookMark()
    const params = WorktreeCreate.parse({
      repo: `id:${p.repo.id}`,
      name: 'moved',
      baseBranch: 'moved',
      branchNameOverride: 'moved',
      branchIntent: 'create-new',
      setupDecision: 'skip',
      forkRepoProgramsOff: true
    })
    await p.runtime.parts.workspaceCreation.createManagedWorktree(
      buildManagedWorktreeCreateArgs(params, {})
    )
    expect(p.hookRan()).toBe(false)
  }, 60_000)

  it('a trusted project runs its config hook as before', async () => {
    const p = hooked(true)
    await workerStart(p)
    expect(p.hookRan()).toBe(true)
  }, 60_000)
})

describe.runIf(configHooks)("the turn-checkpoint shadow and the project's config hooks", () => {
  it('capture and restore run no hook the project config names', async () => {
    const p = hooked(false)
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: p.root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(p.root, 'empty-global')
    }
    await writeFile(env.GIT_CONFIG_GLOBAL, '')
    const run: CheckpointGit = async (args, options) =>
      execFileSync('git', args, {
        cwd: options.cwd,
        encoding: 'utf8',
        input: options.stdin ?? '',
        env: { ...env, ...options.env }
      })
    const store = join(p.root, 'store')
    await mkdir(store)
    const service = createTurnCheckpointService({
      git: run,
      root: store,
      config: () => readForkTurnCheckpointSettings({}),
      now: () => Date.now(),
      busyAgents: () => []
    })
    expect(await service.captureForTurn(p.repo.path, 'baseline')).toBe(true)
    await writeFile(join(p.repo.path, 'b.txt'), 'new\n')
    expect(await service.captureForTurn(p.repo.path, 'turn')).toBe(true)
    const [, baseline] = (await service.list(p.repo.path)).checkpoints
    await service.restore(p.repo.path, baseline.id)
    expect(p.hookRan()).toBe(false)
    // The same hook does run in the project's own git, so the fixture is live.
    git(p.repo.path, 'update-ref', 'refs/heads/probe', 'HEAD')
    expect(p.hookRan()).toBe(true)
  }, 60_000)
})
