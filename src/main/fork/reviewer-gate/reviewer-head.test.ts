// BAD-1529 (round 2): what the reviewer gate counts as the head, and what it asks to be reviewed.
// Through the real gate, the real settings reader, the real local check runner and a real git
// checkout, with a stand-in `codex` on PATH that records its prompt and passes.
import Database from '../../sqlite/sync-database'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readReviewerGateSettings } from '../../../shared/fork/reviewer-gate'
import { localCheckRunner } from '../completion-contract/check-runner'
import { runReviewGate, type ReviewGateDeps } from './reviewer-gate'
import { listReviewRuns, saveReviewGate } from './reviewer-store'
import { REVIEW_PROOF_SH } from './reviewer-proof.test-fixture'

const STUB = `#!/bin/sh
${REVIEW_PROOF_SH}
for last in "$@"; do :; done
printf '%s' "$last" > "$(dirname "$0")/prompt"
echo 'Read the diff.'
proof "$last"
echo 'VERDICT: CLEAN'
`

const folders: string[] = []
const handles: Database.Database[] = []
let savedPath: string | undefined
let bin = ''

function folder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

beforeEach(() => {
  savedPath = process.env.PATH
  bin = folder('review-head-bin-')
  writeFileSync(join(bin, 'codex'), STUB)
  chmodSync(join(bin, 'codex'), 0o755)
  process.env.PATH = `${bin}${delimiter}${savedPath ?? ''}`
})

afterEach(() => {
  process.env.PATH = savedPath
  for (const handle of handles.splice(0)) {
    handle.close()
  }
  for (const dir of folders.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function gitIn(dir: string) {
  return (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim()
}

/**
 * A fork's checkout: upstream's commit (origin/main), the fork's own commit on top (fork/main),
 * and the worker's branch made from fork/main the way Orca makes one (branch.<name>.base in the
 * checkout; Orca's own record of the base is the workspace's creationBase, BAD-1547).
 */
function forkCheckout(): { cwd: string; forkMain: string } {
  const cwd = folder('review-head-work-')
  const git = gitIn(cwd)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.test')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(cwd, 'calc.py'), 'def add(a, b):\n    return a + b\n')
  git('add', '.')
  git('commit', '-q', '-m', 'upstream')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  writeFileSync(join(cwd, 'fork.py'), 'FORK = True\n')
  git('add', '.')
  git('commit', '-q', '-m', 'fork')
  const forkMain = git('rev-parse', 'HEAD')
  git('update-ref', 'refs/remotes/fork/main', 'HEAD')
  git('switch', '-q', '-c', 'work')
  git('config', 'branch.work.base', 'refs/remotes/fork/main')
  writeFileSync(join(cwd, 'calc.py'), 'def add(a, b):\n    return b + a\n')
  git('commit', '-q', '-am', 'work')
  return { cwd, forkMain }
}

/**
 * A fork's clone with two real remotes: origin (upstream) is behind fork, whose main has a commit
 * of its own. Optionally a branch Orca made from fork/main (base record, no upstream), then a
 * branch the worker made from it with `git checkout -b`, which has no record of its own.
 */
function twoRemoteClone(options: { orcaBranch: boolean }): {
  cwd: string
  forkBase: string
  originBase: string
} {
  const root = folder('review-remotes-')
  const seed = join(root, 'seed')
  const git = gitIn(root)
  git('init', '-q', '--bare', '-b', 'main', 'origin.git')
  git('init', '-q', '--bare', '-b', 'main', 'fork.git')
  git('init', '-q', '-b', 'main', 'seed')
  const inSeed = gitIn(seed)
  inSeed('config', 'user.name', 'Test')
  inSeed('config', 'user.email', 'test@example.test')
  inSeed('config', 'commit.gpgsign', 'false')
  writeFileSync(join(seed, 'calc.py'), 'def add(a, b):\n    return a + b\n')
  inSeed('add', '.')
  inSeed('commit', '-q', '-m', 'upstream')
  const originBase = inSeed('rev-parse', 'HEAD')
  inSeed('push', '-q', join(root, 'origin.git'), 'main')
  writeFileSync(join(seed, 'fork.py'), 'FORK = True\n')
  inSeed('add', '.')
  inSeed('commit', '-q', '-m', 'fork')
  const forkBase = inSeed('rev-parse', 'HEAD')
  inSeed('push', '-q', join(root, 'fork.git'), 'main')
  git('clone', '-q', join(root, 'origin.git'), 'work')
  const cwd = join(root, 'work')
  const work = gitIn(cwd)
  work('config', 'user.name', 'Test')
  work('config', 'user.email', 'test@example.test')
  work('config', 'commit.gpgsign', 'false')
  work('remote', 'add', 'fork', join(root, 'fork.git'))
  work('fetch', '-q', 'fork')
  if (options.orcaBranch) {
    work('switch', '-q', '--no-track', '-c', 'team/made-by-orca', 'fork/main')
    work('config', 'branch.team/made-by-orca.base', 'refs/remotes/fork/main')
    work('switch', '-q', '-c', 'probe-own-name')
  } else {
    work('switch', '-q', '--no-track', '-c', 'probe-own-name', 'fork/main')
  }
  writeFileSync(join(cwd, 'probe.md'), 'one new file\n')
  work('add', '.')
  work('commit', '-q', '-m', 'probe')
  return { cwd, forkBase, originBase }
}

function gate(
  cwd: string,
  options: { repoBaseRef?: string; creationBase?: { ref: string; sha: string } } = {}
) {
  const db = new Database(':memory:')
  handles.push(db)
  const delivered: string[] = []
  const escalations: string[] = []
  const deps: ReviewGateDeps = {
    db: { db },
    settings: () => readReviewerGateSettings({}),
    workspace: async () => ({
      target: { cwd, connectionId: null },
      git: true,
      runner: localCheckRunner,
      repoBaseRef: options.repoBaseRef ?? null,
      creationBase: options.creationBase ?? null,
      // BAD-1589: with no record the base is read in the project's own checkout, this one here.
      primary: { cwd, connectionId: null }
    }),
    workerAgent: () => 'claude',
    deliver: async (_dispatchId, text) => {
      delivered.push(text)
      return true
    },
    escalate: async ({ text }) => {
      escalations.push(text)
    },
    sleep: async () => undefined
  }
  const request = {
    taskId: 'task_1',
    dispatchId: 'ctx_1',
    worktreeId: 'wt_1',
    outcome: 'succeeded' as const
  }
  saveReviewGate({ db }, 'task_1', { focus: 'correctness', agent: 'codex', maxRounds: null })
  return {
    report: () => runReviewGate(deps, request),
    reviewed: (count: number) =>
      expect.poll(() => delivered.length, { timeout: 15_000 }).toBe(count),
    runs: () => listReviewRuns({ db }, 'task_1'),
    escalations
  }
}

describe.skipIf(process.platform === 'win32')('the reviewer gate head and base (BAD-1529)', () => {
  it('asks for the work since the merge base with the branch the work was made from', async () => {
    const { cwd, forkMain } = forkCheckout()
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkMain } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    const prompt = readFileSync(join(bin, 'prompt'), 'utf8')
    expect(prompt).toContain(`every change since commit ${forkMain} (its merge base with fork/main`)
    expect(prompt).not.toContain('try origin/main')
    // BAD-1547: the run keeps what it was asked to read.
    expect(g.runs()[0]).toMatchObject({ baseRef: 'fork/main', baseSha: forkMain, changedFiles: 1 })
  })

  it('reviews a head whose uncommitted diff is larger than the runner keeps', async () => {
    const { cwd, forkMain } = forkCheckout()
    writeFileSync(join(cwd, 'calc.py'), `${'# filler line for a large diff\n'.repeat(24_000)}`)
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkMain } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs().map((run) => run.status)).toEqual(['clean'])
    expect(g.escalations).toEqual([])
  })

  it('reviews again after an untracked file changes, and passes the same head', async () => {
    const { cwd, forkMain } = forkCheckout()
    writeFileSync(join(cwd, 'notes.py'), 'LIMIT = 1\n')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkMain } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect((await g.report()).kind).toBe('pass')
    writeFileSync(join(cwd, 'notes.py'), 'LIMIT = 2\n')
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(2)
    expect(g.runs().map((run) => run.status)).toEqual(['clean', 'clean'])
  })

  it('reviews from the fork merge base when the worker renamed its branch by checkout, with origin upstream', async () => {
    const { cwd, forkBase, originBase } = twoRemoteClone({ orcaBranch: true })
    expect(gitIn(cwd)('rev-parse', '--abbrev-ref', 'origin/HEAD')).toBe('origin/main')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkBase } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    const prompt = readFileSync(join(bin, 'prompt'), 'utf8')
    expect(prompt).toContain(`every change since commit ${forkBase} (its merge base with fork/main`)
    expect(prompt).not.toContain(originBase)
  })

  it('reviews from the project base ref setting when the branch has no record and no upstream', async () => {
    const { cwd, forkBase, originBase } = twoRemoteClone({ orcaBranch: false })
    const g = gate(cwd, { repoBaseRef: 'fork/main' })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    const prompt = readFileSync(join(bin, 'prompt'), 'utf8')
    expect(prompt).toContain(`every change since commit ${forkBase} (its merge base with fork/main`)
    expect(prompt).not.toContain(originBase)
  })

  it('falls back to the default remote HEAD only when nothing names a base', async () => {
    const { cwd, originBase } = twoRemoteClone({ orcaBranch: false })
    const g = gate(cwd)
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    const prompt = readFileSync(join(bin, 'prompt'), 'utf8')
    expect(prompt).toContain(
      `every change since commit ${originBase} (its merge base with origin/main`
    )
  })

  // BAD-1547: the agent under review can write the checkout's config, not Orca's record.
  it("ignores a base record the worker set to HEAD in the checkout's config", async () => {
    const { cwd, forkMain } = forkCheckout()
    gitIn(cwd)('config', 'branch.work.base', 'HEAD')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkMain } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    const prompt = readFileSync(join(bin, 'prompt'), 'utf8')
    expect(prompt).toContain(`every change since commit ${forkMain} (its merge base with fork/main`)
    expect(g.runs().map((run) => run.status)).toEqual(['clean'])
  })

  it('ends a review whose base is the head as an error and tells the coordinator', async () => {
    const { cwd } = forkCheckout()
    const head = gitIn(cwd)('rev-parse', 'HEAD')
    // The project's base ref moved onto the head (a worker can move a remote-tracking ref).
    gitIn(cwd)('update-ref', 'refs/remotes/fork/main', 'HEAD')
    const g = gate(cwd, { repoBaseRef: 'fork/main' })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs().map((run) => run.status)).toEqual(['error', 'error'])
    expect(g.runs()[1]).toMatchObject({ baseSha: head, changedFiles: 0 })
    expect(g.runs()[1]?.output).toContain('would cover nothing')
    expect(g.escalations).toHaveLength(1)
    expect(g.escalations[0]).toContain('would cover nothing')
    expect(existsSync(join(bin, 'prompt'))).toBe(false)
  })

  it("reviews uncommitted work from Orca's record when the head is still the base", async () => {
    const { cwd } = forkCheckout()
    const head = gitIn(cwd)('rev-parse', 'HEAD')
    writeFileSync(join(cwd, 'calc.py'), 'def add(a, b):\n    return a + b + 0\n')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: head } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs()).toMatchObject([{ status: 'clean', baseSha: head, changedFiles: 1 }])
  })

  it('is an error when the recorded base is not in the checkout, without falling back', async () => {
    const { cwd } = forkCheckout()
    const g = gate(cwd, {
      repoBaseRef: 'fork/main',
      creationBase: { ref: 'fork/main', sha: 'e'.repeat(40) }
    })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs().map((run) => run.status)).toEqual(['error', 'error'])
    expect(g.runs()[1]?.output).toContain("is not in the checkout's history")
    expect(g.escalations).toHaveLength(1)
  })

  it('reads the recorded base as it is, not as a git replace in the checkout makes it', async () => {
    const { cwd, forkMain } = forkCheckout()
    gitIn(cwd)('replace', forkMain, 'HEAD')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkMain } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs()).toMatchObject([{ status: 'clean', baseSha: forkMain, changedFiles: 1 }])
  })

  it('reads the recorded base as it is, not as a grafts file in the checkout makes it', async () => {
    const { cwd, forkMain } = forkCheckout()
    const head = gitIn(cwd)('rev-parse', 'HEAD')
    // Graft the recorded commit onto the head and make the head parentless, then leave an edit.
    writeFileSync(join(cwd, '.git', 'info', 'grafts'), `${forkMain} ${head}\n${head}\n`)
    writeFileSync(join(cwd, 'calc.py'), 'def add(a, b):\n    return a + b + 1\n')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: forkMain } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs()).toMatchObject([{ status: 'clean', baseSha: forkMain, changedFiles: 1 }])
  })

  it("reviews untracked-only work from Orca's record when the head is still the base", async () => {
    const { cwd } = forkCheckout()
    const head = gitIn(cwd)('rev-parse', 'HEAD')
    writeFileSync(join(cwd, 'notes.py'), 'LIMIT = 1\n')
    const g = gate(cwd, { creationBase: { ref: 'fork/main', sha: head } })
    expect((await g.report()).kind).toBe('hold')
    await g.reviewed(1)
    expect(g.runs()).toMatchObject([{ status: 'clean', baseSha: head }])
  })
})
