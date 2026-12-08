// BAD-1529: on a host whose kernel gives an unprivileged user namespace no capabilities (Ubuntu
// 23.10 and later restrict them through AppArmor), Codex's read-only sandbox cannot start:
// bubblewrap fails before any command runs, and the model still writes VERDICT: CLEAN. Through the
// real gate, the real settings reader, the real local check runner and a real git checkout, with a
// stand-in `codex` on PATH that acts as codex exec does on such a host, as it does once the host
// lets bubblewrap make its namespace, and as a model that only says it was blocked.
import Database from '../../sqlite/sync-database'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readReviewerGateSettings } from '../../../shared/fork/reviewer-gate'
import { localCheckRunner } from '../completion-contract/check-runner'
import { runReviewGate, type ReviewGateDeps } from './reviewer-gate'
import { listReviewRuns, readReviewGate, saveReviewGate } from './reviewer-store'
import { REVIEW_PROOF_SH, commitPastRecordedBase } from './reviewer-proof.test-fixture'

// What codex exec prints on such a host (live run, 2026-12-07), shortened to the lines the gate
// reads. The model quotes the shell tool's output, then gives a verdict anyway.
const STUB = `#!/bin/sh
${REVIEW_PROOF_SH}
for last in "$@"; do :; done
mode=$(cat "$(dirname "$0")/mode")
echo 'sandbox: read-only' >&2
case "$mode" in
  restricted)
    echo 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'
    proof "$last"
    echo 'VERDICT: CLEAN'
    ;;
  paraphrase)
    echo 'I could not read the checkout: every git command returned a sandbox error.'
    proof "$last"
    echo 'VERDICT: CLEAN'
    ;;
  warned)
    echo "warning: Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces." >&2
    printf 'codex\\ntokens used\\n100\\n'
    echo 'Could not read calc.py: the sandbox failed with \`bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\`.'
    proof "$last"
    echo 'VERDICT: CLEAN'
    ;;
  quoted)
    git diff HEAD >/dev/null || exit 1
    echo 'exec'
    echo "/bin/bash -lc 'rg -n RTM_NEWADDR' in $PWD"
    echo ' succeeded in 4ms:'
    echo "sandbox.test.ts:20:    echo 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'"
    echo 'bwrap: setting up uid map: Permission denied'
    echo "  'I could not read the checkout: every git command returned a sandbox error.'"
    echo ''
    printf 'codex\\ntokens used\\n100\\n'
    echo 'calc.py:2 - add ignores overflow; clamp the result.'
    proof "$last"
    echo "VERDICT: $(cat "$(dirname "$0")/verdict")"
    ;;
  *)
    git log -1 --format=%s && git diff HEAD >/dev/null && echo 'Read the diff.' && proof "$last" && echo 'VERDICT: CLEAN'
    ;;
esac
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
  bin = folder('codex-sandbox-bin-')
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

function checkout(): string {
  const dir = folder('codex-sandbox-work-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
  git('init', '-q')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.test')
  writeFileSync(join(dir, 'calc.py'), 'def add(a, b):\n    return a + b\n')
  git('add', '.')
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'start')
  return dir
}

/** The gate with the default reviewer line and a stand-in codex acting as `mode` says. */
async function reviewWith(
  mode: 'restricted' | 'paraphrase' | 'fixed' | 'warned' | 'quoted',
  verdict = 'CLEAN'
) {
  writeFileSync(join(bin, 'mode'), mode)
  writeFileSync(join(bin, 'verdict'), verdict)
  const db = new Database(':memory:')
  handles.push(db)
  const cwd = checkout()
  const creationBase = commitPastRecordedBase(cwd)
  const delivered: string[] = []
  const escalations: string[] = []
  const deps: ReviewGateDeps = {
    db: { db },
    settings: () => readReviewerGateSettings({}),
    workspace: async () => ({
      target: { cwd, connectionId: null },
      git: true,
      runner: localCheckRunner,
      creationBase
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
  await runReviewGate(deps, request)
  await expect.poll(() => delivered.length, { timeout: 15_000 }).toBe(1)
  return {
    runs: listReviewRuns({ db }, 'task_1'),
    gate: readReviewGate({ db }, 'task_1'),
    escalations,
    again: () => runReviewGate(deps, request)
  }
}

describe.skipIf(process.platform === 'win32')(
  'a Codex reviewer whose read-only sandbox cannot start (BAD-1529)',
  () => {
    it('is a reviewer error that names the host fix, never a pass', async () => {
      const r = await reviewWith('restricted')
      expect(r.runs.map((run) => run.status)).toEqual(['error', 'error'])
      expect(r.runs[1]?.output).toContain('RTM_NEWADDR')
      expect(r.runs[1]?.output).toContain('AppArmor')
      expect(r.gate?.escalated).toBe(true)
      expect(r.escalations).toHaveLength(1)
      expect(r.escalations[0]).toContain('reviewer could not run')
      expect((await r.again()).kind).toBe('escalate')
    })

    it('is a reviewer error when the model only says it could not read the checkout', async () => {
      const r = await reviewWith('paraphrase')
      expect(r.runs.map((run) => run.status)).toEqual(['error', 'error'])
      expect(r.runs[1]?.output).toContain('the reviewer said it could not read the work')
      expect(r.gate?.escalated).toBe(true)
      expect((await r.again()).kind).toBe('escalate')
    })

    it('is a reviewer error when Codex warns that its sandbox cannot make a user namespace', async () => {
      const r = await reviewWith('warned')
      expect(r.runs.map((run) => run.status)).toEqual(['error', 'error'])
      expect(r.runs[1]?.output).toContain("the reviewer's own sandbox failed (warning: Codex's")
      expect(r.runs[1]?.output).toContain('AppArmor')
      expect(r.gate?.escalated).toBe(true)
    })

    // BAD-1529 round 2: a live review that read the sandbox tests was thrown away as a sandbox failure.
    it('keeps the findings of a reviewer that read sandbox failure text in the files', async () => {
      const r = await reviewWith('quoted', 'FINDINGS 1')
      expect(r.runs.map((run) => [run.status, run.findingsCount])).toEqual([['findings', 1]])
      expect(r.runs[0]?.output).toContain('calc.py:2 - add ignores overflow')
      expect(r.escalations).toEqual([])
    })

    it('passes a clean reviewer that read sandbox failure text in the files', async () => {
      const r = await reviewWith('quoted')
      expect(r.runs.map((run) => run.status)).toEqual(['clean'])
      expect((await r.again()).kind).toBe('pass')
    })

    it('reviews and passes once the sandbox can run commands', async () => {
      const r = await reviewWith('fixed')
      expect(r.runs.map((run) => run.status)).toEqual(['clean'])
      expect(r.runs[0]?.output).toContain('Read the diff.')
      expect(r.escalations).toEqual([])
      expect((await r.again()).kind).toBe('pass')
    })
  }
)
