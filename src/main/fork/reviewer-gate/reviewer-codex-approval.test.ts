// BAD-1446: since Codex 0.174.0 `codex exec` follows the host's approval settings instead of
// forcing never. Through the real gate, the real settings reader, the real local check runner and
// a real git checkout, with a stand-in `codex` on PATH that behaves like 0.174.0 on a host whose
// config asks a person before commands: it warns and declines unless the line pins never itself.
import Database from '../../sqlite/sync-database'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_CODEX_REVIEW_COMMAND,
  readReviewerGateSettings,
  type ReviewAgent,
  type ForkReviewerGateSettings
} from '../../../shared/fork/reviewer-gate'
import { reviewerFailureReason } from '../../../shared/fork/reviewer-gate-failure'
import { localCheckRunner } from '../completion-contract/check-runner'
import { runReviewGate, type ReviewGateDeps } from './reviewer-gate'
import { listReviewRuns, readReviewGate, saveReviewGate } from './reviewer-store'
import { REVIEW_PROOF_SH, commitPastRecordedBase } from './reviewer-proof.test-fixture'

// What codex exec 0.174.0 prints with approval_policy = "on-request" and a human reviewer in the
// host config (live run, 2026-12-04), shortened to the lines the gate reads.
const WARNING =
  'WARNING: This thread is configured to ask a human for approval. `codex exec` runs non-interactively and immediately rejects approval requests it receives.'
const DECLINED =
  'ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\\"approval request failed\\")" }'

const STUB = `#!/bin/sh
${REVIEW_PROOF_SH}
for last in "$@"; do :; done
policy=
prev=
for arg in "$@"; do
  if [ "$prev" = "-c" ]; then
    case "$arg" in approval_policy=*) policy="\${arg#approval_policy=}" ;; esac
  fi
  prev="$arg"
done
case "$policy" in
  never|'"never"')
    echo 'approval: never' >&2
    # BAD-1486: the transcript shape exec prints for a command that succeeded, then the answer.
    # One stream, so the order the gate reads is the order written.
    printf "exec\\n/bin/bash -lc 'git diff HEAD' in %s\\n succeeded in 4ms:\\n" "$PWD"
    git diff HEAD || exit 1
    printf '\\ncodex\\ntokens used\\n100\\n'
    echo 'Read the diff.'
    if git diff HEAD | grep -q 'approval request failed'; then
      echo 'calc.py:2 the comment says approval request failed, but nothing can fail there.'
      echo 'VERDICT: FINDINGS 1'
    else
      proof "$last"
      echo 'VERDICT: CLEAN'
    fi
    ;;
  *)
    echo '${WARNING}' >&2
    echo 'approval: on-request' >&2
    echo '${DECLINED.replace(/'/gu, `'\\''`)}' >&2
    echo 'The test run was declined.'
    proof "$last"
    echo 'VERDICT: CLEAN'
    ;;
esac
`

// BAD-1486: a Claude reviewer whose answer starts lines with the words of exec's own warning.
const CLAUDE_STUB = `#!/bin/sh
${REVIEW_PROOF_SH}
for last in "$@"; do :; done
git diff HEAD >/dev/null || exit 1
echo '${WARNING}'
echo '${DECLINED.replace(/'/gu, `'\\''`)}'
echo 'Those lines are quoted from calc.py and are fine.'
proof "$last"
echo 'VERDICT: CLEAN'
`

// BAD-1486: a change whose own text holds each of exec's approval phrases.
const PHRASES_CHANGE = `def add(a, b):
    # configured to ask a human for approval; rejects approval requests; approval request failed
    return a + b
`

const folders: string[] = []
const handles: Database.Database[] = []
let savedPath: string | undefined

function folder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

beforeEach(() => {
  savedPath = process.env.PATH
  const bin = folder('codex-approval-bin-')
  writeFileSync(join(bin, 'codex'), STUB)
  chmodSync(join(bin, 'codex'), 0o755)
  writeFileSync(join(bin, 'claude'), CLAUDE_STUB)
  chmodSync(join(bin, 'claude'), 0o755)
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
  const dir = folder('codex-approval-work-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
  git('init', '-q')
  // Its own identity: a CI runner has no global git user.
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.test')
  writeFileSync(join(dir, 'calc.py'), 'def add(a, b):\n    return a + b\n')
  git('add', '.')
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'start')
  return dir
}

function gate(
  settings: ForkReviewerGateSettings,
  options: { agent?: ReviewAgent; change?: string } = {}
) {
  const db = new Database(':memory:')
  handles.push(db)
  const cwd = checkout()
  const creationBase = commitPastRecordedBase(cwd)
  if (options.change) {
    writeFileSync(join(cwd, 'calc.py'), options.change)
  }
  const delivered: string[] = []
  const escalations: string[] = []
  const deps: ReviewGateDeps = {
    db: { db },
    settings: () => readReviewerGateSettings(settings),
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
  saveReviewGate({ db }, 'task_1', {
    focus: 'correctness',
    agent: options.agent ?? 'codex',
    maxRounds: null
  })
  const reviewed = async () => {
    await runReviewGate(deps, request)
    await expect.poll(() => delivered.length, { timeout: 15_000 }).toBe(1)
    return { runs: listReviewRuns({ db }, 'task_1'), gate: readReviewGate({ db }, 'task_1') }
  }
  return { deps, request, delivered, escalations, reviewed }
}

describe.skipIf(process.platform === 'win32')(
  'the Codex reviewer and the host approval settings (BAD-1446)',
  () => {
    it('pins approval policy never beside the read-only sandbox in the default line', () => {
      expect(DEFAULT_CODEX_REVIEW_COMMAND).toMatch(/-c approval_policy=never --sandbox read-only /u)
    })

    it('reviews with the default line on a host whose Codex config asks a person', async () => {
      const g = gate({})
      const { runs } = await g.reviewed()
      expect(runs.map((run) => run.status)).toEqual(['clean'])
      expect(runs[0]?.output).toContain('Read the diff.')
      expect(g.escalations).toEqual([])
      expect(await runReviewGate(g.deps, g.request)).toMatchObject({ kind: 'pass' })
    })

    it('does not pass a review whose requests codex exec declined, and says why', async () => {
      // An owner's line that leaves the approval policy to the host.
      const g = gate({
        forkReviewerCodexCommand:
          'codex exec {model} --sandbox read-only --skip-git-repo-check {prompt}'
      })
      const { runs, gate: stored } = await g.reviewed()
      expect(runs.map((run) => run.status)).toEqual(['error', 'error'])
      expect(runs[1]?.output).toContain('codex exec declined')
      expect(stored?.escalated).toBe(true)
      expect(g.escalations).toHaveLength(1)
      expect(g.escalations[0]).toContain('approval_policy=never')
      expect(g.delivered[0]).toContain('Wait')
      expect((await runReviewGate(g.deps, g.request)).kind).toBe('escalate')
    })
  }
)

describe.skipIf(process.platform === 'win32')(
  "exec's approval phrases as text, not as exec's own lines (BAD-1486)",
  () => {
    it('gives the verdict of a Codex review whose diff and findings hold the phrases', async () => {
      const g = gate({}, { change: PHRASES_CHANGE })
      const { runs } = await g.reviewed()
      expect(runs.map((run) => [run.status, run.findingsCount])).toEqual([['findings', 1]])
      expect(runs[0]?.output).toContain('approval request failed, but nothing can fail')
      expect(g.escalations).toEqual([])
    })

    it("does not read a Claude reviewer's output for exec's refusal", async () => {
      const g = gate({}, { agent: 'claude' })
      const { runs } = await g.reviewed()
      expect(runs.map((run) => run.status)).toEqual(['clean'])
      expect(g.escalations).toEqual([])
    })
  }
)

describe('a declined approval without the warning (BAD-1446)', () => {
  it('is not a review even when the reviewer wrote a clean verdict', () => {
    const reason = reviewerFailureReason({
      output: `${DECLINED}\nVERDICT: CLEAN`,
      reviewer: 'codex',
      exitCode: 0,
      verdict: { kind: 'clean' },
      expected: { headSha: 'abcdef1', files: null }
    })
    expect(reason).toContain('approval request failed')
  })
})
