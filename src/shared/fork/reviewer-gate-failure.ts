// Reviewer gate (BAD-820, FORK.md): when a finished reviewer run is not a review.
import type { ReviewAgent } from './reviewer-gate'
import {
  linesOutsideCommands,
  parseReviewProof,
  reviewerMessageLines,
  reviewerOwnLines,
  type ReviewVerdict
} from './reviewer-transcript'

/**
 * What the reviewing tool's own sandbox or launch prints when it could not run the review at all,
 * as a line of its own. BAD-1529 (round 2): only lines that start with the tool's own words count,
 * so a source file, a test or the model's prose that quotes them is not a sandbox failure.
 */
const REVIEWER_FAILURE_SIGNATURES = [
  /^\s*bwrap:/u,
  /^\s*sandbox-exec:/u,
  /^(?:error|fatal)\b:?\s.*failed to (?:create|set up|initialize|start) (?:the |a )?sandbox/iu,
  // BAD-1529: Codex's Linux sandbox helper when it cannot isolate the run (no usable bubblewrap).
  /^thread '[^']*' panicked at linux-sandbox/u,
  // Codex's own warning when its sandbox probe fails, and its log lines about the sandbox.
  /^warning: Codex's Linux sandbox\b/iu,
  /^(?:\S+\s+)?(?:WARN|ERROR)\s+codex[\w:]*:.*\b(?:bubblewrap|bwrap|sandbox)\b/u
]

/**
 * BAD-1529: what bubblewrap prints when the host lets it make a user namespace but gives it no
 * capabilities there, so it cannot write its uid map or bring up loopback in its network namespace,
 * and Codex's own warning that its sandbox needs user namespaces. On Ubuntu 23.10 and later that is
 * AppArmor's restriction of unprivileged user namespaces.
 */
const USER_NAMESPACE_SIGNATURES = [/\bRTM_NEWADDR\b/u, /setting up uid map/iu, /user namespaces?/iu]

const USER_NAMESPACE_FIX =
  "this host does not let the reviewer's bubblewrap set up a user namespace (on Ubuntu 23.10 and later, AppArmor restricts unprivileged user namespaces): install bubblewrap and give /usr/bin/bwrap an AppArmor profile that allows userns, so Codex uses it instead of its bundled copy; no reviewer command line can fix it"

/**
 * BAD-1529: a reviewer that says it could not read the work. A model whose every command failed
 * can still end with VERDICT: CLEAN, and its tool's output may not reach the gate verbatim, so a
 * clean verdict next to one of these is not a review. Findings are kept: they point at lines read.
 */
const BLOCKED_OBJECT = String.raw`(?:(?:read|access|open|inspect|review)\b|(?:run|execute)\s+(?:any\s+)?(?:git|commands?|shell|tools?)\b|verify\s+(?:any|the|this|these)\s+(?:changes?|diff|work|files?|commit)\b(?![^.\n]*\b(?:runtime|run time|running|executing|execution|production)\b))`
const APOSTROPHE = "['\u2019]"
const BLOCKED_REVIEW_SIGNATURES = [
  new RegExp(
    String.raw`\b(?:I|we)\s+(?:could not|couldn${APOSTROPHE}?t|cannot|can${APOSTROPHE}?t|was unable to|were unable to|am unable to|are unable to|was not able to|were not able to|wasn${APOSTROPHE}?t able to|weren${APOSTROPHE}?t able to)\s+${BLOCKED_OBJECT}`,
    'iu'
  ),
  // BAD-1548: "I'm unable to", "we are not able to".
  new RegExp(
    String.raw`\b(?:I${APOSTROPHE}m|I am|we${APOSTROPHE}re|we are)\s+(?:unable to|not able to)\s+${BLOCKED_OBJECT}`,
    'iu'
  ),
  // BAD-1548: "I do not have access to the repository", "I had no access to git". Access to
  // something else (production, the network) is a limit of the review, not a blocked read.
  new RegExp(
    String.raw`\b(?:I|we)\s+(?:(?:do not|don${APOSTROPHE}?t|did not|didn${APOSTROPHE}?t)\s+have|(?:have|had)\s+no)\s+access\s+to\s+(?:the\s+|this\s+|any\s+|its\s+)?(?:repo(?:sitory)?|checkout|working tree|files?|diff|changes?|code|work|commit|git|commands?|shell|tools?)\b`,
    'iu'
  ),
  /^\s*(?:could not|couldn't|cannot|can't|unable to)\s+(?:read|access|open|inspect|run|execute)\b/iu,
  /\b(?:every|all|each)\s+(?:of\s+(?:my|the)\s+)?(?:shell\s+|git\s+|read\s+)?(?:commands?|tool calls?)\s+(?:I ran\s+)?(?:failed|was blocked|were blocked|was denied|were denied)\b/iu,
  /\bblocked by (?:the |its |my )?sandbox\b/iu,
  /\bsandbox (?:blocked|denied|prevented|failed)\b/iu
]

/**
 * BAD-1446: what `codex exec` (0.174.0 on) prints when the host's or a saved thread's approval
 * settings call for a person: the warning before the run, and the refusal of each request it then
 * declines. The reviewer could not do what it asked to, so its verdict judged less than the head.
 * BAD-1486: only in the shape exec prints them and only for a Codex reviewer: its `WARNING:` line
 * before the first command, and its `ERROR codex...:` log line outside any command's output. The
 * same words in a file, a diff, any command's output or the reviewer's findings are not a refusal.
 */
const APPROVAL_WARNING =
  /^WARNING: .*\b(?:configured to ask a human for approval|rejects approval requests)\b/u
const APPROVAL_DECLINED =
  /^(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+)?ERROR\s+codex[\w:]*:.*\bapproval request failed\b/u

/** BAD-1486: exec's own approval warning or refusal in a Codex run, or undefined. */
function approvalDeclineLine(output: string): string | undefined {
  const lines = linesOutsideCommands(output, true)
  const firstCommand = lines.indexOf('exec')
  const preamble = firstCommand === -1 ? lines : lines.slice(0, firstCommand)
  return (
    preamble.find((line) => APPROVAL_WARNING.test(line)) ??
    lines.find((line) => APPROVAL_DECLINED.test(line))
  )
}

/**
 * BAD-820: why a run that ended is not a review, or null when it is one. A reviewer whose own
 * sandbox failed can still end with a VERDICT line (the model writes one after every tool call
 * failed), so a verdict alone is not proof that anything was read.
 */
export function reviewerFailureReason(input: {
  output: string
  /** BAD-1486: the approval refusal is only `codex exec`'s; a Claude reviewer's output is not read for it. */
  reviewer: ReviewAgent
  exitCode: number | null
  verdict: ReviewVerdict
  /** BAD-1548: what Orca knows the reviewer was given; files is null when Orca has no review base. */
  expected: { headSha: string; files: number | null }
}): string | null {
  const lines = reviewerOwnLines(input.output)
  const signature = lines.find((line) =>
    REVIEWER_FAILURE_SIGNATURES.some((pattern) => pattern.test(line))
  )
  if (signature) {
    const reason = `the reviewer's own sandbox failed (${signature.trim().slice(0, 160)})`
    const userNamespace = lines.some(
      (line) =>
        REVIEWER_FAILURE_SIGNATURES.some((pattern) => pattern.test(line)) &&
        USER_NAMESPACE_SIGNATURES.some((pattern) => pattern.test(line))
    )
    return userNamespace ? `${reason}: ${USER_NAMESPACE_FIX}` : reason
  }
  const declined = input.reviewer === 'codex' ? approvalDeclineLine(input.output) : undefined
  if (declined) {
    return `the reviewer ran where approvals ask a person, so codex exec declined what needed one (${declined.trim().slice(0, 160)}); a Codex reviewer command needs -c approval_policy=never beside --sandbox read-only`
  }
  if (input.output.trim() === '') {
    return `the reviewer printed nothing (exit ${input.exitCode ?? 'none'})`
  }
  if (input.verdict.kind === 'unreadable') {
    return `the reviewer ended (exit ${input.exitCode ?? 'none'}) without a VERDICT line`
  }
  // BAD-1576: only the reviewer's own messages; a diff that `git diff --exit-code` printed is not.
  const blocked =
    input.verdict.kind === 'clean'
      ? reviewerMessageLines(input.output, input.reviewer).find((line) =>
          BLOCKED_REVIEW_SIGNATURES.some((pattern) => pattern.test(line))
        )
      : undefined
  if (blocked) {
    return `the reviewer said it could not read the work, so its clean verdict judged nothing (${blocked.trim().slice(0, 160)})`
  }
  if (input.verdict.kind !== 'clean') {
    return null
  }
  // BAD-1548: a reviewer that did not finish (a Codex run that stopped before its own closing
  // lines) cannot pass, even with a clean verdict and proof in its output.
  if (input.exitCode !== 0) {
    return `the reviewer exited ${input.exitCode ?? 'without a code'} after a clean verdict, so it did not finish the review`
  }
  return cleanProofFailure(input.output, input.reviewer, input.expected)
}

/**
 * BAD-1548: a clean verdict needs the reviewer's proof that it read this change, in its own final
 * message: the head commit and the changed-file count, matching Orca's own. A worker cannot put
 * them there from its diff, and a reviewer that read nothing cannot count the files.
 */
function cleanProofFailure(
  output: string,
  reviewer: ReviewAgent,
  expected: { headSha: string; files: number | null }
): string | null {
  const proof = parseReviewProof(output, reviewer)
  if (!proof) {
    return 'the reviewer wrote VERDICT: CLEAN without the REVIEWED line (the commit it reviewed and the number of changed files), so nothing shows it read the work'
  }
  if (!expected.headSha.startsWith(proof.sha)) {
    return `the reviewer's clean verdict names commit ${proof.sha.slice(0, 12)}, not the head ${expected.headSha.slice(0, 12)} it was asked to review`
  }
  if (expected.files !== null && proof.files !== expected.files) {
    return `the reviewer's clean verdict counts ${proof.files} changed file(s), but the change has ${expected.files}, so it did not read all of it`
  }
  return null
}
