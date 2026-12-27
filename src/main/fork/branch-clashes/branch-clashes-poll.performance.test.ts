// Perf contract (BAD-1418): the branch clashes poll ran `git status` in every branch worktree each
// check, one per workspace every 5 minutes however long it sat idle. This drives the loop the app
// runs (its tick, the full check, the host's scan and git runner) over a throwaway repo with a fake
// clock: idle worktrees cost no `status` until something says they moved, and clashes still show.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { Repo } from '../../../shared/repository/repo-types'
import type { ForkClashResult } from '../../../shared/fork/branch-clashes'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type * as AppGit from '../lost-work/lost-work-app-git'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import { createForkClashTick, TICK_MS } from './branch-clashes-poll'
import { IDLE_STATUS_MS } from './branch-clashes-status-cache'
import { withFlatParts } from '../flat-runtime.test-fixture'
import {
  forkClashesLatest,
  forkClashFleetDeps,
  resetForkClashesForTest,
  runForkClashCheck
} from './branch-clashes-state'

const gitRuns = vi.hoisted(() => [] as { command: string; cwd: string }[])

// The app's own runner, counted: every git the check spawns goes through it.
vi.mock('../lost-work/lost-work-app-git', async (importOriginal) => {
  const actual = await importOriginal<typeof AppGit>()
  return {
    ...actual,
    appLostWorkGit: (feature: Parameters<typeof actual.appLostWorkGit>[0]) => {
      const real = actual.appLostWorkGit(feature)
      return (args: string[], options: Parameters<typeof real>[1]) => {
        gitRuns.push({ command: args[0] ?? '', cwd: options.cwd })
        return real(args, options)
      }
    }
  }
})

type Meta = { lastActivityAt: number; smartTier?: 'working' | 'done'; smartAt?: number }

let sandbox: LostWorkSandbox
let repo: Repo
let paths: { a: string; b: string }
let metas: Map<string, Meta>
let ptys: Map<string, { worktreeId: string; lastOutputAt: number | null }>
let tick: () => Promise<void> | null

const START = Date.UTC(2026, 11, 3, 9, 0, 0)

/** `git status` runs since the last reset, in one worktree or in all. */
function statusRuns(cwd?: string): number {
  return gitRuns.filter((run) => run.command === 'status' && (!cwd || run.cwd === cwd)).length
}

/** Advances the fake clock tick by tick for `ms`, letting each check the loop starts finish. */
async function poll(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += TICK_MS) {
    vi.setSystemTime(Date.now() + TICK_MS)
    await tick()
  }
}

function clashFiles(): string[] {
  const latest: ForkClashResult | null = forkClashesLatest()
  return (latest?.projects ?? []).flatMap((project) => project.files.map((entry) => entry.file))
}

function idOf(path: string): string {
  return composeWorktreeId(repo.id, path)
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  gitRuns.length = 0
  resetForkClashesForTest()
  sandbox = await createLostWorkSandbox()
  const repoPath = (await createLostWorkRepo(sandbox)).path
  repo = { id: 'repo-poll', path: repoPath, displayName: 'poll', kind: 'git' } as unknown as Repo
  paths = { a: join(sandbox.root, 'a'), b: join(sandbox.root, 'b') }
  for (const [name, path] of Object.entries(paths)) {
    await sandbox.run(repoPath, 'worktree', 'add', '-q', '-b', name, path, 'main')
    await commitFile(sandbox, path, `${name}.ts`, `${name}\n`, name)
  }
  metas = new Map()
  ptys = new Map()
  const store = {
    getSettings: () => ({
      forkBranchClashesIntervalMinutes: 5,
      forkBranchClashesPairedServers: false
    }),
    getRepos: () => [repo],
    getWorktreeMeta: (worktreeId: string) => metas.get(worktreeId)
  } as unknown as RuntimeStore
  // The runtime as the check reads it: its store and its terminals (protected `ptysById`).
  const runtime = withFlatParts({
    requireStore: () => store,
    callOrchestrationWorkerServer: () => Promise.reject(new Error('no servers')),
    ptysById: ptys
  })
  tick = createForkClashTick({
    readSettings: () => store.getSettings(),
    check: async () => {
      await runForkClashCheck(forkClashFleetDeps(runtime))
    },
    now: Date.now
  })
})

afterEach(async () => {
  vi.useRealTimers()
  resetForkClashesForTest()
  await sandbox.dispose()
})

describe('branch clashes poll', () => {
  // Real git in throwaway worktrees at every tick of two fake hours.
  it('runs no git status in idle worktrees, and still finds clashes when they move', async () => {
    await poll(2 * 60 * 60_000)
    // 24 checks over two idle hours: one status per worktree at the first, none after (48 before).
    expect(statusRuns()).toBe(2)
    expect(clashFiles()).toEqual([])

    // An agent in b prints while it edits a's file: the next check reads b alone.
    gitRuns.length = 0
    await writeFile(join(paths.b, 'a.ts'), 'from b\n')
    ptys.set('pty-b', { worktreeId: idOf(paths.b), lastOutputAt: Date.now() })
    await poll(5 * 60_000)
    expect(statusRuns()).toBe(1)
    expect(clashFiles()).toEqual(['a.ts'])
    await poll(60 * 60_000)
    expect(statusRuns()).toBe(1)

    // Staging moves the index; a workspace stamp (an agent's turn ended) also reads again.
    gitRuns.length = 0
    await writeFile(join(paths.a, 'staged.ts'), 'staged\n')
    await sandbox.run(paths.a, 'add', 'staged.ts')
    metas.set(idOf(paths.b), { lastActivityAt: 0, smartTier: 'done', smartAt: Date.now() })
    await poll(5 * 60_000)
    expect(statusRuns()).toBe(2)
    await poll(30 * 60_000)
    expect(statusRuns()).toBe(2)

    // An agent at work is read every check.
    gitRuns.length = 0
    metas.set(idOf(paths.a), { lastActivityAt: 0, smartTier: 'working', smartAt: Date.now() })
    await poll(30 * 60_000)
    expect(statusRuns(paths.a)).toBe(6)
    expect(statusRuns(paths.b)).toBe(0)
    metas.set(idOf(paths.a), { lastActivityAt: 0, smartTier: 'done', smartAt: Date.now() })

    // An edit made outside Orca and left unstaged shows once the idle bound passes, not before.
    await poll(5 * 60_000)
    gitRuns.length = 0
    await writeFile(join(paths.a, 'b.ts'), 'from a\n')
    await poll(IDLE_STATUS_MS - 10 * 60_000)
    expect(statusRuns(paths.a)).toBe(0)
    expect(clashFiles()).toEqual(['a.ts'])
    await poll(15 * 60_000)
    expect(statusRuns(paths.a)).toBe(1)
    expect(clashFiles().sort()).toEqual(['a.ts', 'b.ts'])
  }, 60_000)
})
