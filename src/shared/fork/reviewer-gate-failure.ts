// Reviewer gate (BAD-820, FORK.md): when a finished reviewer run is not a review.
import type { ReviewVerdict } from './reviewer-gate'

/** What the reviewing tool's own sandbox or launch prints when it could not run the review at all. */
const REVIEWER_FAILURE_SIGNATURES = [
  /\bbwrap:/u,
  /\bRTM_NEWADDR\b/u,
  /\bsandbox-exec:/u,
  /failed to (?:create|set up|initialize|start) (?:the |a )?sandbox/iu,
  // BAD-1529: Codex's Linux sandbox helper when it cannot isolate the run (no usable bubblewrap).
  /panicked at linux-sandbox/u,
  /requires bubblewrap/iu
]

/**
 * BAD-1529: what bubblewrap prints when the host lets it make a user namespace but gives it no
 * capabilities there, so it cannot write its uid map or bring up loopback in its network namespace.
 * On Ubuntu 23.10 and later that is AppArmor's restriction of unprivileged user namespaces.
 */
const USER_NAMESPACE_SIGNATURES = [/\bRTM_NEWADDR\b/u, /setting up uid map/iu]

const USER_NAMESPACE_FIX =
  "this host does not let the reviewer's bubblewrap set up a user namespace (on Ubuntu 23.10 and later, AppArmor restricts unprivileged user namespaces): install bubblewrap and give /usr/bin/bwrap an AppArmor profile that allows userns, so Codex uses it instead of its bundled copy; no reviewer command line can fix it"

/**
 * BAD-1529: a reviewer that says it could not read the work. A model whose every command failed
 * can still end with VERDICT: CLEAN, and its tool's output may not reach the gate verbatim, so a
 * clean verdict next to one of these is not a review. Findings are kept: they point at lines read.
 */
const BLOCKED_REVIEW_SIGNATURES = [
  /\b(?:I|we)\s+(?:could not|couldn't|cannot|can't|was unable to|were unable to|am unable to|are unable to|was not able to|were not able to)\s+(?:(?:read|access|open|inspect|review)\b|(?:run|execute)\s+(?:any\s+)?(?:git|commands?|shell|tools?)\b)/iu,
  /\b(?:every|all|each)\s+(?:of\s+(?:my|the)\s+)?(?:shell\s+|git\s+|read\s+)?(?:commands?|tool calls?)\s+(?:I ran\s+)?(?:failed|was blocked|were blocked|was denied|were denied)\b/iu,
  /\bblocked by (?:the |its |my )?sandbox\b/iu,
  /\bsandbox (?:blocked|denied|prevented)\b/iu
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
    const reason = `the reviewer's own sandbox failed (${signature.trim().slice(0, 160)})`
    const userNamespace = lines.some((line) =>
      USER_NAMESPACE_SIGNATURES.some((pattern) => pattern.test(line))
    )
    return userNamespace ? `${reason}: ${USER_NAMESPACE_FIX}` : reason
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
  const blocked =
    input.verdict.kind === 'clean'
      ? lines.find((line) => BLOCKED_REVIEW_SIGNATURES.some((pattern) => pattern.test(line)))
      : undefined
  if (blocked) {
    return `the reviewer said it could not read the work, so its clean verdict judged nothing (${blocked.trim().slice(0, 160)})`
  }
  return null
}
