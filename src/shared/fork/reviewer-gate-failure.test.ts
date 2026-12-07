// BAD-1529: a reviewer whose sandbox could not start, or that says it could not read the work, is
// not a review, even when it wrote VERDICT: CLEAN.
import { describe, expect, it } from 'vitest'
import { reviewPrompt } from './reviewer-gate'
import { reviewerFailureReason } from './reviewer-gate-failure'

const clean = { kind: 'clean' } as const

function reason(output: string, verdict: Parameters<typeof reviewerFailureReason>[0]['verdict']) {
  return reviewerFailureReason({ output, exitCode: 0, verdict })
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
    expect(reason(`${line}\nVERDICT: CLEAN`, clean)).toBeNull()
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
    expect(reason(`user\n${prompt}\nRead the diff.\nVERDICT: CLEAN`, clean)).toBeNull()
  })
})
