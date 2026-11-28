// BAD-1031: what a finished worker leaves behind, over throwaway repos with a real origin. Files
// whose content reached the base elsewhere are leftovers; anything else, even one byte, is dirty.
// A nested worktree of a landed branch is a leftover; a squash-merged branch and one whose merged
// pull request holds its commits read as landed.
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import type { WorkerCleanupGh } from '../worker-cleanup/worker-cleanup-git'
import { fetchWorkerArchiveBases, readWorkerArchiveLanding } from './worker-archive-git'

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

/** The coordinator commits the worker's patch on main and pushes it; the worker fetches. */
async function landOnMain(files: Record<string, string>, worker: string): Promise<void> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(repoPath, file, '..'), { recursive: true })
    await writeFile(join(repoPath, file), text)
    await sandbox.run(repoPath, 'add', file)
  }
  await sandbox.run(repoPath, 'commit', '-q', '-m', 'landed elsewhere')
  await sandbox.run(repoPath, 'push', '-q', 'origin', 'main')
  await sandbox.run(worker, 'fetch', '-q', 'origin')
}

const read = (path: string, gh: WorkerCleanupGh | null = null) =>
  readWorkerArchiveLanding(sandbox.git, path, undefined, undefined, { gh })

describe('leftover copies of merged work', () => {
  it('reads staged, changed and untracked files already on the base as leftovers', async () => {
    const path = await addWorktree('staged-only')
    await writeFile(join(path, 'README.md'), 'hello, edited\n')
    await mkdir(join(path, 'docs'))
    await writeFile(join(path, 'docs', 'guide.md'), 'new guide\n')
    await writeFile(join(path, 'notes.txt'), 'untracked note\n')
    await sandbox.run(path, 'add', 'README.md', 'docs/guide.md')
    expect((await read(path)).dirtyFiles).toBe(3)
    await landOnMain(
      {
        'README.md': 'hello, edited\n',
        'docs/guide.md': 'new guide\n',
        'notes.txt': 'untracked note\n'
      },
      path
    )
    expect(await read(path)).toMatchObject({ dirtyFiles: 0, leftoverFiles: 3, unlandedCommits: 0 })
  })

  it('keeps a file dirty when its staged copy differs from the base, though the working copy matches', async () => {
    const path = await addWorktree('staged-other')
    await writeFile(join(path, 'README.md'), 'staged version\n')
    await sandbox.run(path, 'add', 'README.md')
    await writeFile(join(path, 'README.md'), 'final\n')
    await landOnMain({ 'README.md': 'final\n' }, path)
    expect(await read(path)).toMatchObject({ dirtyFiles: 1 })
  })

  it('keeps the workspace dirty when one change is not on the base', async () => {
    const path = await addWorktree('half-landed')
    await writeFile(join(path, 'a.txt'), 'landed\n')
    await writeFile(join(path, 'b.txt'), 'only here\n')
    await landOnMain({ 'a.txt': 'landed\n', 'b.txt': 'only here, but changed\n' }, path)
    expect(await read(path)).toMatchObject({ dirtyFiles: 1, leftoverFiles: 1 })
  })

  it('reads a deleted file as leftover only when the base deleted it too', async () => {
    const path = await addWorktree('deleted')
    await rm(join(path, 'README.md'))
    expect((await read(path)).dirtyFiles).toBe(1)
    await sandbox.run(repoPath, 'rm', '-q', 'README.md')
    await sandbox.run(repoPath, 'commit', '-q', '-m', 'drop readme')
    await sandbox.run(repoPath, 'push', '-q', 'origin', 'main')
    await sandbox.run(path, 'fetch', '-q', 'origin')
    expect(await read(path)).toMatchObject({ dirtyFiles: 0, leftoverFiles: 1 })
  })

  it('takes a clean nested worktree of a landed branch as leftover, and a nested one with work as dirty', async () => {
    const path = await addWorktree('outer')
    const nested = await addWorktree('inner', join(path, 'wt-nested'))
    await commitFile(sandbox, nested, 'inner.txt', 'inner\n', 'inner work')
    await sandbox.run(nested, 'push', '-q', 'origin', 'inner:main')
    await sandbox.run(path, 'fetch', '-q', 'origin')
    expect(await read(path)).toMatchObject({
      dirtyFiles: 0,
      leftoverFiles: 1,
      nestedWorktrees: [nested]
    })
    await writeFile(join(nested, 'scratch.txt'), 'not landed\n')
    expect(await read(path)).toMatchObject({ dirtyFiles: 1 })
  })

  it('never takes a nested clone (its own repository) as leftover', async () => {
    const path = await addWorktree('with-clone')
    await sandbox.run(path, 'clone', '-q', join(sandbox.root, 'project-origin.git'), 'copy')
    expect(await read(path)).toMatchObject({ dirtyFiles: 1 })
  })

  it('fetches the bases so work merged since the last fetch reads as landed', async () => {
    const path = await addWorktree('stale')
    await writeFile(join(path, 'x.txt'), 'x\n')
    await writeFile(join(repoPath, 'x.txt'), 'x\n')
    await sandbox.run(repoPath, 'add', 'x.txt')
    await sandbox.run(repoPath, 'commit', '-q', '-m', 'x')
    await sandbox.run(repoPath, 'push', '-q', 'origin', 'main')
    // main moved in the shared repo, but origin/main in it has not been fetched since... reset it.
    await sandbox.run(repoPath, 'update-ref', 'refs/remotes/origin/main', 'HEAD~1')
    await sandbox.run(repoPath, 'update-ref', 'refs/heads/main', 'HEAD~1')
    expect((await read(path)).dirtyFiles).toBe(1)
    expect(await fetchWorkerArchiveBases(sandbox.git, path)).toBe(true)
    expect(await read(path)).toMatchObject({ dirtyFiles: 0, leftoverFiles: 1 })
  })
})

describe('a branch that landed by squash merge or pull request', () => {
  it('reads a squash-merged branch as landed by its files', async () => {
    const path = await addWorktree('squashed')
    await commitFile(sandbox, path, 'a.txt', 'a\n', 'a')
    await commitFile(sandbox, path, 'b.txt', 'b\n', 'b')
    expect((await read(path)).unlandedCommits).toBe(2)
    await landOnMain({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, path)
    expect(await read(path)).toMatchObject({ unlandedCommits: 0, landedBy: 'files' })
  })

  it('reads a squash merge as landed by patch when the base changed the file again since', async () => {
    const path = await addWorktree('squashed-then-edited')
    await commitFile(sandbox, path, 'a.txt', 'a\n', 'a')
    await commitFile(sandbox, path, 'a2.txt', 'a2\n', 'a2')
    await landOnMain({ 'a.txt': 'a\n', 'a2.txt': 'a2\n' }, path)
    await landOnMain({ 'a.txt': 'a, edited later\n' }, path)
    expect(await read(path)).toMatchObject({ unlandedCommits: 0, landedBy: 'squash' })
  })

  it('reads a branch whose only commits are in a merged pull request as landed, per gh', async () => {
    const path = await addWorktree('first-of-pr')
    const sha = await commitFile(sandbox, path, 'a.txt', 'a\n', 'first commit of the PR')
    // The pull request went on with more commits, and was squashed with them: no patch matches.
    await landOnMain({ 'a.txt': 'a, finished in review\n' }, path)
    expect((await read(path)).unlandedCommits).toBe(1)
    const asked: string[][] = []
    const gh: WorkerCleanupGh = async (args) => {
      asked.push(args)
      return JSON.stringify([{ commits: [{ oid: sha }, { oid: 'f'.repeat(40) }] }])
    }
    expect(await read(path, gh)).toMatchObject({ unlandedCommits: 0, landedBy: 'pull-request' })
    expect(asked[0]).toEqual(expect.arrayContaining(['--head', 'first-of-pr', '--state', 'merged']))
    const otherPr: WorkerCleanupGh = async () =>
      JSON.stringify([{ commits: [{ oid: 'e'.repeat(40) }] }])
    expect((await read(path, otherPr)).unlandedCommits).toBe(1)
  })
})
