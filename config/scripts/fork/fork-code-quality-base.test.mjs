// BAD-1638: the changed-lines gate measures a fork branch from fork/main when that ref exists, and
// from origin/main (upstream's order) when it does not.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectAddedLineRanges } from '../preflight/changed-checks/check-changed-code-quality.mjs'

const dirs = []

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function commit(cwd, file, text) {
  writeFileSync(path.join(cwd, file), text)
  git(cwd, ['add', file])
  git(cwd, ['commit', '-q', '--no-gpg-sign', '-m', file])
  return git(cwd, ['rev-parse', 'HEAD'])
}

/** upstream.ts on origin/main, fork.ts on fork/main, branch.ts on the branch being checked. */
function repo({ withForkMain }) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'fork-code-quality-base-'))
  dirs.push(cwd)
  git(cwd, ['init', '-q', '-b', 'work'])
  const upstream = commit(cwd, 'upstream.ts', 'export const a = 1\n')
  git(cwd, ['update-ref', 'refs/remotes/origin/main', upstream])
  const forkMain = commit(cwd, 'fork.ts', 'export const b = 2\n')
  if (withForkMain) {
    git(cwd, ['update-ref', 'refs/remotes/fork/main', forkMain])
  }
  commit(cwd, 'branch.ts', 'export const c = 3\n')
  return cwd
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('changed-lines base in the fork', () => {
  it('measures from fork/main when the ref exists', () => {
    const cwd = repo({ withForkMain: true })
    const { comparisonBase, rangesByFile } = collectAddedLineRanges(cwd, undefined)
    expect(comparisonBase).toBe(git(cwd, ['rev-parse', 'fork/main']))
    expect([...rangesByFile.keys()]).toEqual(['branch.ts'])
  })

  it('falls back to origin/main without a fork/main ref', () => {
    const cwd = repo({ withForkMain: false })
    const { comparisonBase, rangesByFile } = collectAddedLineRanges(cwd, undefined)
    expect(comparisonBase).toBe(git(cwd, ['rev-parse', 'origin/main']))
    expect([...rangesByFile.keys()].sort()).toEqual(['branch.ts', 'fork.ts'])
  })
})
