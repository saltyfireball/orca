// Perf contract (BAD-1203): an idle repository's worktree catalog was re-listed every 5 minutes even
// when its admin fingerprint had not moved (about 870 `git worktree list` runs an hour over 56 repos).
// With the fork's ceiling an unchanged repo is listed two or three times an hour; a commit still shows at once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import type { Repo } from '../../shared/repository/repo-types'
import { parseWorktreeList } from '../../shared/git/worktrees/git-worktree-porcelain-parser'
import { createLocalAdminFingerprintVerifier } from '../runtime/workspaces/catalog/repo-worktree-admin-fingerprint'
import {
  invalidateWorktreeCatalogForRepo,
  readWorktreeCatalog
} from '../workspaces/catalog/repo-worktree-catalog-owner'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from './lost-work/lost-work.test-fixture'

let sandbox: LostWorkSandbox
let repo: Repo
let scans: number

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  const created = await createLostWorkRepo(sandbox)
  repo = {
    id: 'catalog-ceiling',
    path: created.path,
    displayName: 'ceiling',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  invalidateWorktreeCatalogForRepo(repo.id)
  scans = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
})

afterEach(async () => {
  vi.useRealTimers()
  invalidateWorktreeCatalogForRepo(repo.id)
  await sandbox.dispose()
})

function read() {
  return readWorktreeCatalog(
    repo,
    'local:default',
    { kind: 'runtime', maxAgeMs: 30_000, verifier: createLocalAdminFingerprintVerifier(repo) },
    {
      scan: async () => {
        scans += 1
        const out = await sandbox.git(['worktree', 'list', '--porcelain'], { cwd: repo.path })
        return { kind: 'rows', worktrees: parseWorktreeList(out) }
      }
    }
  )
}

describe('verified worktree catalog ceiling', () => {
  // Upstream staggers each repo's ceiling by up to a quarter, so 22.5 to 30 minutes (BAD-1448).
  it('lists an idle repo two or three times an hour and a moved one at its next read', async () => {
    const worktree = join(sandbox.root, 'w')
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'w', worktree, 'main')
    for (let at = 0; at < 60 * 60_000; at += 30_000) {
      vi.setSystemTime(at)
      await read()
    }
    expect(scans).toBeGreaterThanOrEqual(2)
    expect(scans).toBeLessThanOrEqual(3)
    const idle = scans

    await commitFile(sandbox, worktree, 'x.ts', 'x\n', 'x')
    vi.setSystemTime(60 * 60_000 + 30_000)
    const moved = await read()
    expect(scans).toBe(idle + 1)
    const rows =
      moved.observation?.outcome.kind === 'rows' ? moved.observation.outcome.worktrees : []
    expect(rows.find((row) => row.path === worktree)?.head).toBe(
      await sandbox.run(worktree, 'rev-parse', 'HEAD')
    )
  })
})
