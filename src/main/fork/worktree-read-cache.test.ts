// BAD-1190: held worktrees are not re-read by every sweep pass. Real git, no fakes for the folder.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BlockedReadCache, readWorktreeFingerprint, STATE_CACHE_MS } from './worktree-read-cache'
import { runWorkerCleanupSweep, WorkerCleanupMemory } from './worker-cleanup/worker-cleanup-sweep'
import type { WorkerCleanupCandidate } from './worker-cleanup/worker-cleanup-query'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

let dir: string
const git = (...args: string[]): string =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'read-cache-'))
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t.test')
  git('config', 'user.name', 't')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'a')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('readWorktreeFingerprint', () => {
  it('moves on a commit and stands still otherwise', async () => {
    const before = await readWorktreeFingerprint(dir)
    expect(await readWorktreeFingerprint(dir)).toBe(before)
    writeFileSync(join(dir, 'b.txt'), 'b')
    git('add', '-A')
    git('commit', '-q', '-m', 'two')
    expect(await readWorktreeFingerprint(dir)).not.toBe(before)
  })

  it('is null for a folder that is not a checkout', async () => {
    expect(await readWorktreeFingerprint(join(dir, 'missing'))).toBeNull()
  })
})

describe('BlockedReadCache', () => {
  it('reuses a blocked answer, drops one that lets the sweep act, and expires', async () => {
    const cache = new BlockedReadCache<number>()
    let reads = 0
    const ask = async (): Promise<number> => ++reads
    const blocked = (value: number): boolean => value < 10
    const print = async (): Promise<string> => 'p'
    expect(await cache.read('k', 0, print, ask, blocked)).toBe(1)
    expect(await cache.read('k', 1_000, print, ask, blocked)).toBe(1)
    expect(await cache.read('k', 1_000, async () => 'moved', ask, blocked)).toBe(2)
    expect(await cache.read('k', STATE_CACHE_MS + 5_000, async () => 'moved', ask, blocked)).toBe(3)
    expect(await cache.read('none', 0, async () => null, ask, blocked)).toBe(4)
    expect(await cache.read('none', 0, async () => null, ask, blocked)).toBe(5)
    reads = 20
    expect(await cache.read('open', 0, print, ask, blocked)).toBe(21)
    expect(await cache.read('open', 0, print, ask, blocked)).toBe(22)
  })
})

describe('worker cleanup sweep over a real held worktree', () => {
  const candidate = (): WorkerCleanupCandidate =>
    ({
      resourceId: 'r1',
      dispatchId: 'd1',
      worktreeId: `repo::${dir}`,
      paneKey: null,
      terminalHandle: null,
      doneAtMs: 0,
      pendingQuestion: false,
      unreadReport: false
    }) as unknown as WorkerCleanupCandidate

  it('reads git once while a dirty worktree stays as it is, again after a commit', async () => {
    writeFileSync(join(dir, 'a.txt'), 'changed')
    git('add', '-A')
    let statusRuns = 0
    const memory = new WorkerCleanupMemory()
    const deps = (): Parameters<typeof runWorkerCleanupSweep>[0] => ({
      settings: { forkWorkerCleanupOnDone: true },
      nowMs: Date.now() + 10 * 60_000,
      candidates: [candidate()],
      inTurn: () => false,
      turnStartedAt: () => undefined,
      worktreePath: () => dir,
      worktreeState: async (path) => {
        statusRuns += 1
        const out = execFileSync('git', ['-C', path, 'status', '--porcelain'], {
          encoding: 'utf8',
          // As the app's git runner does: a status read must not rewrite the index it is judged by.
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
        })
        return { dirty: out.split('\n').filter(Boolean).length, unpushed: 0 }
      },
      worktreeFingerprint: readWorktreeFingerprint,
      isMerged: async () => false,
      chatSession: () => null,
      close: async () => [],
      release: async () => false
    })
    const first = await runWorkerCleanupSweep(deps(), memory)
    expect(first.skipped.get('r1')).toBe('uncommitted')
    await runWorkerCleanupSweep(deps(), memory)
    await runWorkerCleanupSweep(deps(), memory)
    expect(statusRuns).toBe(1)
    git('commit', '-q', '-m', 'three')
    const after = await runWorkerCleanupSweep(deps(), memory)
    expect(statusRuns).toBe(2)
    expect(after.skipped.has('r1')).toBe(false)
  })
})
