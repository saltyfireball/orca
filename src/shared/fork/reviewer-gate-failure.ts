// Reviewer gate (BAD-820, FORK.md): when a finished reviewer run is not a review.
import type { ReviewVerdict } from './reviewer-gate'

/** What the reviewing tool's own sandbox or launch prints when it could not run the review at all. */
const REVIEWER_FAILURE_SIGNATURES = [
  /\bbwrap:/u,
  /\bRTM_NEWADDR\b/u,
  /\bsandbox-exec:/u,
  /failed to (?:create|set up|initialize|start) (?:the |a )?sandbox/iu
]

/**
 * BAD-1446: what `codex exec` (0.174.0 on) prints when the host's or a saved thread's approval
 * settings call for a person: the warning before the run, and the refusal of each request it then
 * declines. The reviewer could not do what it asked to, so its verdict judged less than the head.
 */
const APPROVAL_DECLINE_SIGNATURES = [
  /configured to ask a human for approval/iu,
  /rejects approval requests/iu,
  /approval request failed/iu
]

/**
 * BAD-820: why a run that ended is not a review, or null when it is one. A reviewer whose own
 * sandbox failed can still end with a VERDICT line (the model writes one after every tool call
 * failed), so a verdict alone is not proof that anything was read.
 */
export function reviewerFailureReason(input: {
  output: string
  exitCode: number | null
  verdict: ReviewVerdict
}): string | null {
  const lines = input.output.replace(/\r\n?/gu, '\n').split('\n')
  const signature = lines.find((line) =>
    REVIEWER_FAILURE_SIGNATURES.some((pattern) => pattern.test(line))
  )
  if (signature) {
    return `the reviewer's own sandbox failed (${signature.trim().slice(0, 160)})`
  }
  const declined = lines.find((line) =>
    APPROVAL_DECLINE_SIGNATURES.some((pattern) => pattern.test(line))
  )
  if (declined) {
    return `the reviewer ran where approvals ask a person, so codex exec declined what needed one (${declined.trim().slice(0, 160)}); a Codex reviewer command needs -c approval_policy=never beside --sandbox read-only`
  }
  if (input.output.trim() === '') {
    return `the reviewer printed nothing (exit ${input.exitCode ?? 'none'})`
  }
  if (input.verdict.kind === 'unreadable') {
    return `the reviewer ended (exit ${input.exitCode ?? 'none'}) without a VERDICT line`
  }
  return null
}
