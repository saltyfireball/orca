// BAD-1529: a reviewer whose sandbox could not start, or that says it could not read the work, is
// not a review, even when it wrote VERDICT: CLEAN.
import { describe, expect, it } from 'vitest'
import { reviewPrompt } from './reviewer-gate'
import { reviewerFailureReason } from './reviewer-gate-failure'

const clean = { kind: 'clean' } as const

type Verdict = Parameters<typeof reviewerFailureReason>[0]['verdict']

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12'
/** BAD-1548: the proof line a clean reviewer ends its final message with. */
const PROOF = `REVIEWED: ${HEAD} FILES 2`

function reason(output: string, verdict: Verdict, reviewer: 'claude' | 'codex' = 'codex') {
  return reviewerFailureReason({
    output,
    reviewer,
    exitCode: 0,
    verdict,
    expected: { headSha: HEAD, files: 2 }
  })
}

describe('reviewerFailureReason (BAD-1529)', () => {
  it('names the host fix when bubblewrap cannot bring up loopback in its namespace', () => {
    const why = reason(
      'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\nVERDICT: CLEAN',
      clean
    )
    expect(why).toContain("the reviewer's own sandbox failed (bwrap: loopback")
    expect(why).toContain('AppArmor')
    expect(why).toContain('/usr/bin/bwrap')
  })

  it('names the host fix when bubblewrap cannot write its uid map', () => {
    const why = reason('bwrap: setting up uid map: Permission denied\nVERDICT: CLEAN', clean)
    expect(why).toContain('allows userns')
  })

  it('keeps the plain reason for a sandbox failure that is not the user namespace', () => {
    const why = reason(
      'sandbox-exec: sandbox_apply: Operation not permitted\nVERDICT: CLEAN',
      clean
    )
    expect(why).toBe(
      "the reviewer's own sandbox failed (sandbox-exec: sandbox_apply: Operation not permitted)"
    )
  })

  it("is an error when Codex's Linux sandbox helper panicked for want of bubblewrap", () => {
    const why = reason(
      "thread 'main' panicked at linux-sandbox/src/linux_run_main.rs:391:9:\nfilesystem-restricted execution requires bubblewrap to isolate app-server sockets\nVERDICT: CLEAN",
      clean
    )
    expect(why).toContain('panicked at linux-sandbox')
  })

  it.each([
    'I could not read the checkout: every command returned an error.',
    "I couldn't run git diff, so nothing was reviewed.",
    'We were unable to access the repository.',
    'All shell commands failed before they ran.',
    'Every command I ran was blocked.',
    'Reading the diff was blocked by the sandbox.',
    'The sandbox denied each read.'
  ])('does not pass a clean verdict next to: %s', (line) => {
    expect(reason(`${line}\nVERDICT: CLEAN`, clean)).toContain(
      'the reviewer said it could not read the work'
    )
  })

  it('keeps findings from a reviewer that also says one file could not be read', () => {
    expect(
      reason(
        'I could not read the binary asset, but src/app.ts:4 divides by zero.\nVERDICT: FINDINGS 1',
        { kind: 'findings', count: 1 }
      )
    ).toBeNull()
  })

  it.each([
    'Read the diff of src/app.ts and src/app.test.ts. I cannot see any defect.',
    'I did not run the code, as asked. Nothing must change.',
    'The new loader handles a file it could not read by returning null.'
  ])('passes an ordinary clean review: %s', (line) => {
    expect(reason(`${line}\n${PROOF}\nVERDICT: CLEAN`, clean)).toBeNull()
  })

  it('reads what a command that failed printed, but not what one that succeeded printed', () => {
    const failure = 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'
    const ran = (status: string) =>
      `exec\n/bin/bash -lc 'cat a.ts' in /w\n ${status} in 2ms:\n${failure}\n\ncodex\nsrc/a.ts:3 - off by one.\nVERDICT: FINDINGS 1`
    const findings = { kind: 'findings', count: 1 } as const
    expect(reason(ran('exited 1'), findings)).toContain('AppArmor')
    expect(reason(ran('succeeded'), findings)).toBeNull()
    expect(reason(`src/a.test.ts:9: '${failure}'\nVERDICT: FINDINGS 1`, findings)).toBeNull()
  })

  it('does not read the prompt the tool echoes as a reviewer that was blocked', () => {
    const prompt = reviewPrompt({ headSha: 'abcdef1', focus: 'correctness' })
    expect(prompt).toContain('If you could not read the changes')
    expect(reason(`user\n${prompt}\nRead the diff.\n${PROOF}\nVERDICT: CLEAN`, clean)).toBeNull()
  })
})

describe("codex exec's approval refusal (BAD-1486)", () => {
  const warning =
    'WARNING: This thread is configured to ask a human for approval. `codex exec` runs non-interactively and immediately rejects approval requests it receives.'
  const declined =
    '2026-01-02T03:04:05.678901Z ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\\"approval request failed\\")" }'
  const phrases = [
    'configured to ask a human for approval',
    'rejects approval requests',
    'approval request failed'
  ]
  const findings = { kind: 'findings', count: 1 } as const

  it.each([warning, declined])(
    'is an error for a Codex reviewer, even with a verdict: %s',
    (line) => {
      expect(reason(`${line}\nRead the diff.\nVERDICT: CLEAN`, clean)).toContain(
        'codex exec declined'
      )
    }
  )

  it.each(phrases)('keeps the verdict of a review whose diff and findings hold: %s', (phrase) => {
    const read = `exec\n/bin/bash -lc 'git diff' in /w\n succeeded in 2ms:\n+// ${phrase}\n+const A = /${phrase}/u\n\ncodex\ntokens used\n9\n`
    const failed = `exec\n/bin/bash -lc 'git diff --exit-code' in /w\n exited 1 in 2ms:\n+  /${phrase}/iu,\n\ncodex\ntokens used\n9\n`
    const quoted = `src/a.ts:3 the pattern for "${phrase}" is not anchored.\nVERDICT: FINDINGS 1`
    expect(reason(`${read}${quoted}`, findings)).toBeNull()
    expect(reason(`${failed}${quoted}`, findings)).toBeNull()
    expect(
      reason(
        `${read}Nothing must change; the ${phrase} text is a test.\n${PROOF}\nVERDICT: CLEAN`,
        clean
      )
    ).toBeNull()
  })

  it("does not take exec's lines from a command's output or after the first command", () => {
    const log = `exec\n/bin/bash -lc 'cat saved.log' in /w\n exited 1 in 2ms:\n${warning}\n${declined}\n\ncodex\ntokens used\n9\n`
    expect(reason(`${log}saved.log:1 is stale.\nVERDICT: FINDINGS 1`, findings)).toBeNull()
    const prose = `exec\n/bin/bash -lc 'git diff' in /w\n succeeded in 2ms:\n+x\n\ncodex\n${warning}\ntokens used\n9\n`
    expect(
      reason(`${prose}That line is quoted from a.ts and is fine.\n${PROOF}\nVERDICT: CLEAN`, clean)
    ).toBeNull()
  })

  it("does not read a Claude reviewer's output for codex exec's lines", () => {
    expect(reason(`${warning}\n${declined}\n${PROOF}\nVERDICT: CLEAN`, clean, 'claude')).toBeNull()
  })
})

describe('a clean verdict needs proof that the reviewer read the work (BAD-1548)', () => {
  it.each([
    "I wasn't able to run git diff.",
    "I'm unable to read the files.",
    'I do not have access to the repository.',
    'I could not verify the change.',
    'We\u2019re unable to open the checkout.'
  ])('does not pass a clean verdict next to: %s', (line) => {
    expect(reason(`${line}\n${PROOF}\nVERDICT: CLEAN`, clean)).toContain(
      'the reviewer said it could not read the work'
    )
  })

  it('is an error without the proof line, or with a head or a count that is not the change', () => {
    expect(reason('Read the diff.\nVERDICT: CLEAN', clean)).toContain('without the REVIEWED line')
    expect(reason('REVIEWED: 1234567 FILES 2\nVERDICT: CLEAN', clean)).toContain(
      'names commit 1234567, not the head'
    )
    expect(reason(`REVIEWED: ${HEAD} FILES 3\nVERDICT: CLEAN`, clean)).toContain(
      'counts 3 changed file(s), but the change has 2'
    )
  })

  it('does not pass a clean verdict from a reviewer that did not exit 0', () => {
    for (const exitCode of [1, null]) {
      const why = reviewerFailureReason({
        output: `${PROOF}\nVERDICT: CLEAN`,
        reviewer: 'codex',
        exitCode,
        verdict: clean,
        expected: { headSha: HEAD, files: 2 }
      })
      expect(why).toContain('so it did not finish the review')
    }
  })

  it('takes an abbreviated head, any count without a base, and findings without proof', () => {
    expect(reason(`REVIEWED: ${HEAD.slice(0, 9)} FILES 2\nVERDICT: CLEAN`, clean)).toBeNull()
    const noBase = reviewerFailureReason({
      output: `REVIEWED: ${HEAD} FILES 7\nVERDICT: CLEAN`,
      reviewer: 'claude',
      exitCode: 0,
      verdict: clean,
      expected: { headSha: HEAD, files: null }
    })
    expect(noBase).toBeNull()
    expect(
      reason('a.ts:3 is wrong.\nVERDICT: FINDINGS 1', { kind: 'findings', count: 1 })
    ).toBeNull()
  })

  it('keeps the clean reviews that only describe what they did not do', () => {
    for (const line of [
      'I did not run the code, as asked.',
      'I do not have access to production, so the timeout values are not confirmed there.',
      'I could not verify it at runtime, since I was asked not to run it.',
      'Read every changed file. I could not verify the changes at runtime, as asked.'
    ]) {
      expect(reason(`${line}\n${PROOF}\nVERDICT: CLEAN`, clean)).toBeNull()
    }
  })
})

describe("the blocked-review phrases are read in the reviewer's own messages only (BAD-1576)", () => {
  const diff = [
    'diff --git a/src/shared/fork/reviewer-gate-failure.test.ts b/src/shared/fork/reviewer-gate-failure.test.ts',
    "+    'Reading the diff was blocked by the sandbox.',",
    "+    'The sandbox denied each read.',",
    "+    'I could not read the checkout: every command returned an error.',"
  ].join('\n')
  const review = (message: string) =>
    `exec\n/bin/bash -lc "rg -n 'blocked by the sandbox' src" in /w\n exited 1 in 3ms:\n\nexec\n/bin/bash -lc 'git diff --exit-code main -- src/shared/fork/reviewer-gate-failure.test.ts' in /w\n exited 1 in 4ms:\n${diff}\n\n${message}tokens used\n9\nRead both changed files.\n${PROOF}\nVERDICT: CLEAN`

  it("passes a clean review of the gate's own test file read with git diff --exit-code", () => {
    expect(reason(review('codex\nThe new cases only add phrases.\n'), clean)).toBeNull()
  })

  it('is still an error when the reviewer itself says it could not read the work', () => {
    for (const message of [
      'codex\nI could not read the checkout.\n',
      'thinking\nThe sandbox denied each read.\n'
    ]) {
      expect(reason(review(message), clean)).toContain(
        'the reviewer said it could not read the work'
      )
    }
  })

  it('is still an error when the sandbox cannot start', () => {
    const run = `exec\n/bin/bash -lc 'git diff --exit-code' in /w\n exited 1 in 2ms:\nbwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n\ncodex\ntokens used\n9\n${PROOF}\nVERDICT: CLEAN`
    expect(reason(run, clean)).toContain("the reviewer's own sandbox failed (bwrap: loopback")
  })
})
