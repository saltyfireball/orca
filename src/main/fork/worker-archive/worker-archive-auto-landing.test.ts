import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readAutoWorkerArchiveLanding } from './worker-archive-auto-landing'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('reads a blocked workspace once while its git state stands still (BAD-1190)', async () => {
  dir = mkdtempSync(join(tmpdir(), 'auto-landing-'))
  const git = (...args: string[]): void => void execFileSync('git', ['-C', dir, ...args])
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t.test')
  git('config', 'user.name', 't')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'a')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  let reads = 0
  const worktree = { id: 'repo::auto', path: dir, lastActivityAt: 1 }
  const blocked = async () => {
    reads += 1
    return { dirtyFiles: 2, unlandedCommits: 0 }
  }
  await readAutoWorkerArchiveLanding(worktree, blocked)
  await readAutoWorkerArchiveLanding(worktree, blocked)
  expect(reads).toBe(1)
  // Used again: read again.
  await readAutoWorkerArchiveLanding({ ...worktree, lastActivityAt: 2 }, blocked)
  expect(reads).toBe(2)
  // A landed workspace is acted on, never remembered.
  const landed = async () => {
    reads += 1
    return { dirtyFiles: 0, unlandedCommits: 0 }
  }
  const other = { ...worktree, id: 'repo::landed' }
  await readAutoWorkerArchiveLanding(other, landed)
  await readAutoWorkerArchiveLanding(other, landed)
  expect(reads).toBe(4)
})
