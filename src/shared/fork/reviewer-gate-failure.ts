// Reviewer gate (BAD-820, FORK.md): when a finished reviewer run is not a review.
import type { ReviewAgent, ReviewVerdict } from './reviewer-gate'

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
const BLOCKED_REVIEW_SIGNATURES = [
  /\b(?:I|we)\s+(?:could not|couldn't|cannot|can't|was unable to|were unable to|am unable to|are unable to|was not able to|were not able to)\s+(?:(?:read|access|open|inspect|review)\b|(?:run|execute)\s+(?:any\s+)?(?:git|commands?|shell|tools?)\b)/iu,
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

/** Codex's transcript: the output of a command that succeeded, which is what the reviewer read. */
const READ_OUTPUT_START = /^\s*succeeded in [^:\n]*:\s*$/u
/** Codex's transcript: any other command's output, which is the tool's own result. */
const RUN_OUTPUT_START = /^\s*(?:exited -?\d+|failed|declined|timed out)\b[^:\n]*:\s*$/u
const SECTION_HEADER = /^(?:codex|exec|thinking|user|tokens used|hook: .*|tool .*|mcp: .*)$/u

/** The lines outside the output of the commands the reviewer ran; `failed` also skips failed ones. */
function linesOutside(output: string, failed: boolean): string[] {
  const own: string[] = []
  let reading = false
  for (const line of output.replace(/\r\n?/gu, '\n').split('\n')) {
    if (READ_OUTPUT_START.test(line) || (failed && RUN_OUTPUT_START.test(line))) {
      reading = true
      continue
    }
    if (reading && !SECTION_HEADER.test(line) && !RUN_OUTPUT_START.test(line)) {
      continue
    }
    reading = false
    own.push(line)
  }
  return own
}

/**
 * BAD-1529 (round 2): the reviewer run's lines without what a command that succeeded printed. That
 * is text the reviewer read (a file, a diff, a search), so the failure text in a test it read is
 * not its own sandbox failing, nor its own words. A command that failed keeps its output: a sandbox
 * that cannot start fails every command.
 */
export function reviewerOwnLines(output: string): string[] {
  return linesOutside(output, false)
}

/** BAD-1486: exec's own approval warning or refusal in a Codex run, or undefined. */
function approvalDeclineLine(output: string): string | undefined {
  const lines = linesOutside(output, true)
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
  const blocked =
    input.verdict.kind === 'clean'
      ? lines.find((line) => BLOCKED_REVIEW_SIGNATURES.some((pattern) => pattern.test(line)))
      : undefined
  if (blocked) {
    return `the reviewer said it could not read the work, so its clean verdict judged nothing (${blocked.trim().slice(0, 160)})`
  }
  return null
}
