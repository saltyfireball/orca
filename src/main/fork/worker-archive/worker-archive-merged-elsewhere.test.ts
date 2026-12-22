// BAD-1055: finished workspaces whose work is merged but read as held. Real git repos with a real
// origin and the real archive pass; only gh is stood in. Real work still holds each time.
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import type { WorkerCleanupGh } from '../worker-cleanup/worker-cleanup-git'
import { runWorkerArchivePass, type WorkerArchiveDeps } from './worker-archive-cleanup'
import { readWorkerArchiveLanding } from './worker-archive-git'
import { removeRegisteredNestedWorktrees } from './worker-archive-nested'
import type { ForkMountIo } from '../worktree-mount-stop/worktree-mount-stop'

let sandbox: LostWorkSandbox
let repoPath: string

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  repoPath = (await createLostWorkRepo(sandbox)).path
})

afterEach(async () => {
  await sandbox.dispose()
})

async function addWorktree(branch: string, at = join(sandbox.root, `wt-${branch}`)) {
  await sandbox.run(repoPath, 'worktree', 'add', '-q', '-b', branch, at, 'main')
  return at
}

/** The base branch moves on main and is pushed; the worker's checkout fetches it. */
async function mainCommit(file: string, text: string, worker: string): Promise<void> {
  await mkdir(join(repoPath, file, '..'), { recursive: true })
  await writeFile(join(repoPath, file), text)
  await sandbox.run(repoPath, 'add', file)
  await sandbox.run(repoPath, 'commit', '-q', '-m', `main ${file}`)
  await sandbox.run(repoPath, 'push', '-q', 'origin', 'main')
  await sandbox.run(worker, 'fetch', '-q', 'origin')
}

const read = (path: string, gh: WorkerCleanupGh | null = null) =>
  readWorkerArchiveLanding(sandbox.git, path, undefined, undefined, { gh })

describe('a leftover that equals an older version of the file on the base', () => {
  it('reads a staged first draft and an untracked one as merged, but not a draft with a new line', async () => {
    const path = await addWorktree('draft')
    await mainCommit('plan.md', 'first draft\n', path)
    await mainCommit('plan.md', 'final plan\n', path)
    await sandbox.run(path, 'merge', '-q', '--ff-only', 'origin/main')
    await writeFile(join(path, 'plan.md'), 'first draft\n')
    await sandbox.run(path, 'add', 'plan.md')
    expect(await read(path)).toMatchObject({ dirtyFiles: 0, leftoverFiles: 1 })

    await writeFile(join(path, 'plan.md'), 'first draft\nplus a thought only here\n')
    expect(await read(path)).toMatchObject({ dirtyFiles: 1 })
  })

  it('reads a file as merged when every added line is on the base tip, and not when one is not', async () => {
    const path = await addWorktree('lines')
    await mainCommit('notes.txt', 'one\ntwo\nthree\n', path)
    await writeFile(join(path, 'notes.txt'), 'three\none\n')
    expect(await read(path)).toMatchObject({ dirtyFiles: 0, leftoverFiles: 1 })

    await writeFile(join(path, 'notes.txt'), 'three\none\nfour\n')
    expect(await read(path)).toMatchObject({ dirtyFiles: 1 })
  })

  it('keeps a file that only deletes lines, a file the base never had, and a staged copy that differs', async () => {
    const path = await addWorktree('real-work')
    await mainCommit('notes.txt', 'one\ntwo\n', path)
    await writeFile(join(path, 'notes.txt'), '')
    await writeFile(join(path, 'other.txt'), 'one\ntwo\n')
    expect(await read(path)).toMatchObject({ dirtyFiles: 2 })

    await writeFile(join(path, 'other.txt'), '')
    await writeFile(join(path, 'notes.txt'), 'one\nstaged only\n')
    await sandbox.run(path, 'add', 'notes.txt')
    await writeFile(join(path, 'notes.txt'), 'two\n')
    expect((await read(path)).dirtyFiles).toBeGreaterThanOrEqual(1)
    expect((await read(path)).dirtyFiles).toBe(2)
  })
})

const MERGED = '2026-11-29T10:00:00Z'

/** gh as the repo's merged pull requests answer it: each pull request names its commits. */
function ghWith(
  pulls: { number: number; mergedAt: string | null; commits: string[] }[]
): WorkerCleanupGh {
  return async (args) => {
    const route = args.find((arg) => arg.startsWith('repos/')) ?? ''
    const ofCommit = route.match(/\/commits\/([0-9a-f]+)\/pulls$/)
    if (ofCommit) {
      return JSON.stringify(
        pulls
          .filter((pull) => pull.commits.includes(ofCommit[1]))
          .map((pull) => ({ number: pull.number, merged_at: pull.mergedAt }))
      )
    }
    const ofPull = route.match(/\/pulls\/(\d+)\/commits$/)
    const pull = pulls.find((entry) => entry.number === Number(ofPull?.[1]))
    return JSON.stringify([(pull?.commits ?? []).map((sha) => ({ sha }))])
  }
}

describe('commits that are in a merged pull request under another branch name', () => {
  async function branchWithThreeCommits() {
    const path = await addWorktree('feature-r3')
    const shas = [
      await commitFile(sandbox, path, 'a.txt', 'a\n', 'a'),
      await commitFile(sandbox, path, 'b.txt', 'b\n', 'b'),
      await commitFile(sandbox, path, 'c.txt', 'c\n', 'c')
    ]
    // The pull request went on in review and was squashed: no patch on the base matches.
    await mainCommit('a.txt', 'a, reworked\n', path)
    await mainCommit('b.txt', 'b, reworked\n', path)
    await mainCommit('c.txt', 'c, reworked\n', path)
    return { path, shas }
  }

  it('reads them as landed when a merged pull request holds every one, and not otherwise', async () => {
    const { path, shas } = await branchWithThreeCommits()
    expect((await read(path)).unlandedCommits).toBe(3)
    const inReview = [...shas, 'd'.repeat(40)]
    expect(
      await read(path, ghWith([{ number: 908, mergedAt: MERGED, commits: inReview }]))
    ).toMatchObject({ unlandedCommits: 0, landedBy: 'pull-request' })
    expect(
      (await read(path, ghWith([{ number: 908, mergedAt: null, commits: inReview }])))
        .unlandedCommits
    ).toBe(3)
    expect(
      (await read(path, ghWith([{ number: 908, mergedAt: MERGED, commits: shas.slice(0, 2) }])))
        .unlandedCommits
    ).toBe(3)
    const failing: WorkerCleanupGh = async () => {
      throw new Error('gh: not signed in')
    }
    expect((await read(path, failing)).unlandedCommits).toBe(3)
  })

  it('reads a commit that lands in a different merged pull request than its neighbours as landed too', async () => {
    const { path, shas } = await branchWithThreeCommits()
    const gh = ghWith([
      { number: 1, mergedAt: MERGED, commits: shas.slice(0, 2) },
      { number: 2, mergedAt: MERGED, commits: shas.slice(2) }
    ])
    expect(await read(path, gh)).toMatchObject({ unlandedCommits: 0, landedBy: 'pull-request' })
  })
})

describe('a clean nested worktree whose commits are merged', () => {
  async function nestedAtMergedCommit() {
    const path = await addWorktree('outer')
    const nested = join(path, 'wt965')
    await sandbox.run(repoPath, 'worktree', 'add', '-q', '--detach', nested, 'main')
    const sha = await commitFile(sandbox, nested, 'inner.txt', 'inner\n', 'inner work')
    await mainCommit('inner.txt', 'inner, reworked\n', path)
    return { path, nested, sha }
  }

  it('does not hold the workspace once its commits are in a merged pull request, and holds when they are not', async () => {
    const { path, nested, sha } = await nestedAtMergedCommit()
    expect(await read(path)).toMatchObject({ dirtyFiles: 1 })
    const gh = ghWith([{ number: 7, mergedAt: MERGED, commits: [sha] }])
    expect(await read(path, gh)).toMatchObject({
      dirtyFiles: 0,
      leftoverFiles: 1,
      nestedWorktrees: [nested]
    })
    await writeFile(join(nested, 'scratch.txt'), 'not merged\n')
    expect(await read(path, gh)).toMatchObject({ dirtyFiles: 1 })
  })

  function archiveDeps(
    path: string,
    gh: WorkerCleanupGh,
    removed: string[],
    mountIo?: ForkMountIo
  ): WorkerArchiveDeps {
    return {
      settings: {},
      nowMs: 10 * 3_600_000,
      records: [
        {
          worktreeId: 'w1',
          created: { workerStartedAt: 1_000_000, released: true },
          dispatches: [
            {
              dispatchId: 'd1',
              state: 'succeeded',
              finishedAtMs: 3_600_000,
              keptOpen: false,
              takenOver: false,
              paneKey: null,
              terminalHandle: null,
              creatorSessionId: null,
              creatorPaneKey: null
            }
          ]
        }
      ],
      worktree: () => ({
        id: 'w1',
        name: 'outer',
        path,
        branch: 'outer',
        createdAt: 500_000,
        isPinned: false,
        isMainWorktree: false,
        lastActivityAt: 0
      }),
      turnStartedAt: () => undefined,
      focused: new Set(),
      botOf: () => null,
      landing: (worktree) =>
        readWorkerArchiveLanding(sandbox.git, worktree.path, undefined, undefined, { gh }),
      remove: async (worktree, _force, landed = []) => {
        const left = await removeRegisteredNestedWorktrees(
          sandbox.git,
          worktree.path,
          landed,
          mountIo
        )
        expect(left).toEqual([])
        removed.push(worktree.id)
      }
    }
  }

  it('takes the nested worktree out with git before the workspace goes, through the archive pass', async () => {
    const { path, nested, sha } = await nestedAtMergedCommit()
    const gh = ghWith([{ number: 7, mergedAt: MERGED, commits: [sha] }])
    const removed: string[] = []
    const deps = archiveDeps(path, gh, removed)
    const { rows } = await runWorkerArchivePass(deps, { mode: 'manual', dryRun: false })
    expect(rows).toMatchObject([{ outcome: 'remove', nestedWorktrees: 1 }])
    expect(removed).toEqual(['w1'])
    expect(await sandbox.run(repoPath, 'worktree', 'list', '--porcelain')).not.toContain(nested)
  })

  // BAD-2060: git worktree remove deletes ignored files, so a disk mounted at an ignored folder of the
  // nested worktree was emptied before the workspace's own delete reached the BAD-2007 check.
  it('refuses the archive, naming the mount, when a disk is mounted inside the nested worktree', async () => {
    const { path, nested, sha } = await nestedAtMergedCommit()
    const gh = ghWith([{ number: 7, mergedAt: MERGED, commits: [sha] }])
    // The mount's files, under a folder the repository ignores (its shared info/exclude), so the
    // nested worktree still reads clean and landed.
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), 'data/\n')
    await mkdir(join(nested, 'data'), { recursive: true })
    const precious = join(nested, 'data', 'precious.txt')
    await writeFile(precious, 'lives on another disk\n')
    expect(await read(path, gh)).toMatchObject({ dirtyFiles: 0, nestedWorktrees: [nested] })
    const mountPoint = join(await realpath(nested), 'data')
    const mountIo: ForkMountIo = {
      platform: 'linux',
      realpath: (target) => realpath(target),
      hostMounts: async () => ['/', mountPoint],
      wslRealpath: async () => {
        throw new Error('not a WSL path')
      },
      wslMounts: async () => []
    }
    const removed: string[] = []
    const { rows } = await runWorkerArchivePass(archiveDeps(path, gh, removed, mountIo), {
      mode: 'manual',
      dryRun: false
    })
    expect(rows).toMatchObject([{ worktreeId: 'w1', outcome: 'failed' }])
    expect(rows[0]?.error).toContain(`something is mounted inside it (${mountPoint})`)
    expect(removed).toEqual([])
    expect(await readFile(precious, 'utf8')).toBe('lives on another disk\n')
    expect(await sandbox.run(repoPath, 'worktree', 'list', '--porcelain')).toContain(nested)
  })

  it('leaves a nested worktree with work in it, and the workspace, in place', async () => {
    const { path, nested, sha } = await nestedAtMergedCommit()
    await writeFile(join(nested, 'scratch.txt'), 'not merged\n')
    const gh = ghWith([{ number: 7, mergedAt: MERGED, commits: [sha] }])
    expect((await read(path, gh)).dirtyFiles).toBe(1)
    expect(await removeRegisteredNestedWorktrees(sandbox.git, path, [nested])).toEqual([nested])
  })
})
