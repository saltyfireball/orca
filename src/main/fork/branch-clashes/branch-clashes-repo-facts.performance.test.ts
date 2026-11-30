// Perf contract (BAD-1203): each branch clashes check ran six git commands per idle repository
// every 5.5 minutes. Through the host's own wiring (its git runner, worktree listing and kept
// answers) over a throwaway repo, an idle repository now costs a check no git runs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import { STATE_CACHE_MS } from '../worktree-read-cache'
import type { ClashScanDeps } from './branch-clashes-git'
import { forkClashStoreDeps, scanForkClashesNow } from './branch-clashes-host'

let sandbox: LostWorkSandbox
let repoPath: string
let gitCalls: string[]
let listings: number
let nowMs: number
let deps: ClashScanDeps
let store: RuntimeStore

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  repoPath = (await createLostWorkRepo(sandbox)).path
  const repo = {
    id: 'repo-facts',
    path: repoPath,
    displayName: 'facts',
    kind: 'git'
  } as unknown as Repo
  store = {
    getSettings: () => ({ forkBranchClashesUncommitted: false }),
    getRepos: () => [repo]
  } as unknown as RuntimeStore
  const real = forkClashStoreDeps(store)
  gitCalls = []
  listings = 0
  nowMs = 1_000_000
  deps = {
    ...real,
    now: () => nowMs,
    git: (args, options) => {
      gitCalls.push(args[0] === 'remote' && args[1] ? `remote ${args[1]}` : args[0])
      return real.git(args, options)
    },
    listWorktrees: (r, signal) => {
      listings += 1
      return real.listWorktrees(r, signal)
    }
  }
})

afterEach(async () => {
  await sandbox.dispose()
})

async function pass() {
  gitCalls = []
  listings = 0
  const report = await scanForkClashesNow(store, undefined, undefined, deps)
  return report.repos[0]
}

async function addWorktree(name: string): Promise<string> {
  const path = join(sandbox.root, name)
  await sandbox.run(repoPath, 'worktree', 'add', '-q', '-b', name, path, 'main')
  return path
}

describe('branch clashes repo facts', () => {
  it('runs no git for a repo whose git state did not move, and reads again when it does', async () => {
    const a = await addWorktree('a')
    const b = await addWorktree('b')
    await commitFile(sandbox, a, 'shared.ts', 'a\n', 'a')
    await commitFile(sandbox, b, 'shared.ts', 'b\n', 'b')

    const first = await pass()
    expect(gitCalls).toContain('remote get-url')
    expect(gitCalls.filter((call) => call === 'remote')).toHaveLength(1)
    expect(listings).toBe(1)
    await pass()
    const idle = await pass()
    expect(gitCalls).toEqual([])
    expect(listings).toBe(0)
    expect(idle).toEqual(first)

    await commitFile(sandbox, a, 'more.ts', 'a\n', 'a2')
    const committed = await pass()
    expect(listings).toBe(1)
    expect(committed.branches.find((entry) => entry.branch === 'a')?.files.sort()).toEqual([
      'more.ts',
      'shared.ts'
    ])

    await pass()
    await commitFile(sandbox, repoPath, 'base.ts', 'm\n', 'm')
    await sandbox.run(repoPath, 'push', '-q', 'origin', 'main')
    const moved = await pass()
    expect(gitCalls).toContain('rev-parse')
    expect(moved.branches.every((entry) => entry.behind === 1)).toBe(true)

    await pass()
    await sandbox.run(repoPath, 'remote', 'set-url', 'origin', 'git@example.test:Team/Facts.git')
    const renamed = await pass()
    expect(renamed.projectKey).toBe('example.test/team/facts')

    await pass()
    nowMs += STATE_CACHE_MS
    await pass()
    expect(listings).toBe(1)
  })
})
