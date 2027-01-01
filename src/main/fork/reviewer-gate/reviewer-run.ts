// Reviewer gate (BAD-683, BAD-820, FORK.md): running one review to its end. A run that is not a
// review (the reviewing tool's sandbox failed, empty output, no verdict) is an error, retried here,
// never a finding.
import { createHash } from 'node:crypto'
import {
  cleanLetter,
  DEFAULT_CLAUDE_REVIEW_COMMAND,
  exhaustedLetter,
  findingsLetter,
  findingsText,
  MANAGED_MCP_CLAUDE_REVIEW_COMMAND,
  parseReviewVerdict,
  REVIEWER_GATE_MAX_ERRORS_PER_HEAD,
  reviewCommandLine,
  reviewErrorLetter,
  reviewEscalationText,
  type ReviewAgent,
  type ReviewRunRecord
} from '../../../shared/fork/reviewer-gate'
import { reviewerFailureReason } from '../../../shared/fork/reviewer-gate-failure'
import { refName, type ReviewBase } from '../../../shared/fork/reviewer-gate-base'
import { resolveProjectCreationBase } from '../../../shared/fork/review-creation-base'
import { tailLines } from '../../../shared/fork/completion-contract'
import { runClaudeBackgroundAttempts } from '#shared/text-generation/launch/claude-background-run-isolation'
import { notifyForkInboxSourceChanged } from '../idle-recovery/idle-recovery-sources'
import {
  finishReviewRun,
  setReviewEscalated,
  setReviewWorkerTold,
  type ReviewWorkerTold
} from './reviewer-store'
import type { RawRun } from '../completion-contract/check-runner'
import type { ReviewGateDeps, ReviewGateRequest, ReviewWorkspace } from './reviewer-gate'

// BAD-1529 (round 2): the commit, then hashes of the status, the diff and every untracked file's
// contents, so the output stays a few lines (the runner keeps only its tail) and an edit to an
// untracked file is a new head.
// BAD-1547: every git read of the gate ignores replace objects and grafts (`git replace` or a
// grafts file in the checkout can make one commit read as another's tree or parents). A POSIX shell
// points GIT_GRAFT_FILE at a path that cannot exist (an existing file, even an empty one, makes git
// print a deprecation hint into the output); Windows cmd cannot prefix a variable, so it reads grafts.
const GRAFTLESS_GIT = 'GIT_GRAFT_FILE=/dev/null/no-grafts git --no-replace-objects'
function gitFor(workspace: ReviewWorkspace): string {
  const cmd =
    process.platform === 'win32' && !workspace.target.connectionId && !workspace.target.wslDistro
  return cmd ? 'git --no-replace-objects' : GRAFTLESS_GIT
}

function headCommand(git: string): string {
  return [
    `${git} rev-parse HEAD`,
    `${git} status --porcelain=v1 -uall 2>&1 | git hash-object --stdin`,
    `${git} diff HEAD 2>&1 | git hash-object --stdin`,
    `${git} ls-files --others --exclude-standard 2>&1 | git hash-object --stdin-paths 2>&1 | git hash-object --stdin`
  ].join(' && ')
}
/** `git hash-object` of nothing: the status line of a checkout with no change, tracked or not. */
const EMPTY_BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'
const DELIVERY_ATTEMPT_DELAYS_MS = [3000, 6000, 12_000, 24_000, 48_000, 60_000, 60_000, 60_000]

/** A counting gate for the reviews running at once on this host. */
const waiting: (() => void)[] = []
let running = 0

async function withReviewSlot<T>(limit: number, run: () => Promise<T>): Promise<T> {
  while (running >= limit) {
    await new Promise<void>((resolve) => waiting.push(resolve))
  }
  running += 1
  try {
    return await run()
  } finally {
    running -= 1
    waiting.shift()?.()
  }
}

/** The commit, a key for it plus every uncommitted change, and whether there is no such change. */
export type Head = { sha: string; key: string; clean?: boolean }

export async function readHead(workspace: ReviewWorkspace): Promise<Head | null> {
  const raw = await workspace.runner(workspace.target, headCommand(gitFor(workspace)), 60_000)
  const lines = raw.output.split('\n')
  const sha = lines[0]?.trim() ?? ''
  if (raw.exitCode !== 0 || !/^[0-9a-f]{40,64}$/u.test(sha)) {
    return null
  }
  const clean = lines[1]?.trim() === EMPTY_BLOB
  return { sha, key: createHash('sha1').update(raw.output).digest('hex'), clean }
}

/** One git read in the checkout; empty when it fails (no record, no upstream, detached HEAD). */
async function gitRead(workspace: ReviewWorkspace, command: string): Promise<string> {
  const run = await workspace.runner(workspace.target, command, 60_000)
  return run.exitCode === 0 ? run.output.trim() : ''
}

/** BAD-1547: the review's base, whether it is Orca's own record, or why Orca will not use it. */
export type ReviewBaseRead = { base: ReviewBase | null; recorded: boolean; problem: string | null }

/** BAD-1589: why a workspace with no record and no resolvable project base has no review. */
export const NO_REVIEW_BASE_PROBLEM =
  "Orca has no recorded review base for this workspace, and neither the project's base ref setting nor the default remote's HEAD resolves in the project's own checkout, so the review has nothing to compare the work with; set the project's base ref and report again"

/**
 * BAD-1529, BAD-1547: the commit the review starts from, the merge base of the head with the
 * commit Orca recorded when it created the branch (in its own workspace record, so a worker that
 * made its own branch with `git checkout -b` is still reviewed from it). Nothing in the checkout's
 * config or reflog is read: the agent under review can write them. A record that does not resolve
 * is a problem, not a reason to fall back to refs the worker can move.
 * BAD-1589: with no record (a workspace older than the record), the base is the merge base of the
 * head with the project's base ref, else the default remote's HEAD, read in the project's primary
 * checkout, never the worker's, and kept as the workspace's record so later reviews use it. With
 * none of those the review has no base, which is a problem: the reviewer never picks one.
 */
export async function readReviewBase(
  workspace: ReviewWorkspace,
  headSha?: string
): Promise<ReviewBaseRead> {
  const mergeBase = async (target: string): Promise<string | null> => {
    const sha = await gitRead(workspace, `${gitFor(workspace)} merge-base HEAD ${target}`)
    return /^[0-9a-f]{40,64}$/u.test(sha) ? sha : null
  }
  const recorded = workspace.creationBase
  if (recorded) {
    const ref = refName(recorded.ref) ?? 'recorded-base'
    const sha = await mergeBase(recorded.sha)
    return sha
      ? { base: { ref, sha }, recorded: true, problem: null }
      : {
          base: null,
          recorded: true,
          problem: `the base commit Orca recorded for this workspace (${recorded.sha.slice(0, 12)} from ${ref}) is not in the checkout's history, so the review has no base to read from`
        }
  }
  const primary = workspace.primary
  if (!primary || !headSha) {
    return { base: null, recorded: false, problem: NO_REVIEW_BASE_PROBLEM }
  }
  const git = gitFor(workspace)
  // One at a time: an SSH workspace gets one channel, not several. Each word is a commit id, a
  // checked ref name or a fixed argument, so the line needs no quoting.
  const filled = await resolveProjectCreationBase(
    (args) => gitRead({ ...workspace, target: primary }, `${git} ${args.join(' ')}`),
    { head: headSha, repoBaseRef: workspace.repoBaseRef }
  )
  if (!filled) {
    return { base: null, recorded: false, problem: NO_REVIEW_BASE_PROBLEM }
  }
  // A base that is the head itself (a ref moved onto the work) is refused below and never kept.
  if (filled.sha !== headSha) {
    workspace.recordBase?.(filled)
  }
  return { base: filled, recorded: false, problem: null }
}

/**
 * BAD-1548: how many files the review covers, as `git diff --name-only <base>` lists them in the
 * checkout; the reviewer reports the same count as proof it read the change. Null without a base
 * or when the read fails.
 */
export async function readChangedFileCount(
  workspace: ReviewWorkspace,
  base: ReviewBase | null
): Promise<number | null> {
  if (!base) {
    return null
  }
  // Counted in the checkout: the runner keeps only the tail of a long listing.
  const run = await workspace.runner(
    workspace.target,
    `${gitFor(workspace)} diff --name-only ${base.sha} | wc -l`,
    60_000
  )
  const count = run.output.trim()
  return run.exitCode === 0 && /^\d+$/u.test(count) ? Number.parseInt(count, 10) : null
}

async function deliverWithRetry(
  deps: ReviewGateDeps,
  dispatchId: string,
  text: string
): Promise<boolean> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  for (let attempt = 0; attempt <= DELIVERY_ATTEMPT_DELAYS_MS.length; attempt += 1) {
    const delivered = await deps.deliver(dispatchId, text).catch(() => false)
    if (delivered === 'unreachable') {
      return false
    }
    if (delivered) {
      return true
    }
    const delay = DELIVERY_ATTEMPT_DELAYS_MS[attempt]
    if (delay === undefined) {
      return false
    }
    await sleep(delay)
  }
  return false
}

/**
 * BAD-820: tells the worker the result and records how. A worker whose chat or terminal would not
 * take the text (an idle terminal worker on a host that cannot prove its prompt is empty) still
 * gets it in its orchestration mailbox, so a result is never dropped in silence.
 */
export async function tellWorker(
  deps: ReviewGateDeps,
  request: ReviewGateRequest,
  text: string
): Promise<void> {
  let told: ReviewWorkerTold = 'not-told'
  if (await deliverWithRetry(deps, request.dispatchId, text)) {
    told = 'sent'
  } else if (deps.mail && (await deps.mail(request.dispatchId, text).catch(() => false))) {
    told = 'mailed'
  }
  try {
    setReviewWorkerTold(deps.db, request.taskId, told)
    notifyForkInboxSourceChanged()
  } catch {
    // The record only words the inbox row; the worker was already told (or not) above.
  }
}

export function letterFor(run: ReviewRunRecord, maxRounds: number): string {
  if (run.status === 'clean') {
    return cleanLetter(run)
  }
  if (run.status === 'findings') {
    return run.round > maxRounds
      ? exhaustedLetter(run, maxRounds)
      : findingsLetter({ run, maxRounds })
  }
  return reviewErrorLetter(run)
}

export type ReviewInput = {
  runId: number
  request: ReviewGateRequest
  workspace: ReviewWorkspace
  head: Head
  prompt: string
  /** The reviewing tool, which decides what its own failure looks like (BAD-1486). */
  reviewer: ReviewAgent
  /** BAD-1548: Orca's count of the files the review covers; null when it has no base. */
  changedFiles: number | null
  /** BAD-1547: why the review's base cannot bound it (it is the head); the run is then an error. */
  baseProblem: string | null
  template: string
  model: string
  maxRounds: number
  /** Records another run of the same head, for a retry. */
  startAgain: () => number
}

/** BAD-2354: the built-in Claude line once more without its strict MCP flag where a policy refuses it. */
function runReviewer(deps: ReviewGateDeps, input: ReviewInput, timeoutMs: number): Promise<RawRun> {
  const { workspace, template } = input
  return runClaudeBackgroundAttempts({
    agentId: template === DEFAULT_CLAUDE_REVIEW_COMMAND ? 'claude' : 'own-command',
    run: (strictMcp) =>
      workspace.runner(
        workspace.target,
        reviewCommandLine({
          template: strictMcp ? template : MANAGED_MCP_CLAUDE_REVIEW_COMMAND,
          prompt: input.prompt,
          model: input.model,
          platform: deps.platform ?? process.platform
        }),
        timeoutMs
      ),
    // One line alone: Claude refused to start, and no reviewer wrote it.
    failedExit: ({ exitCode, output }) =>
      /^Error: [^\r\n]*$/u.test(output.trim())
        ? { exitCode, stdout: output, stderr: '' }
        : undefined
  })
}

/** One run of the reviewer, recorded. A run that is not a review is an error, never a finding. */
async function attemptReview(deps: ReviewGateDeps, input: ReviewInput): Promise<ReviewRunRecord> {
  const settings = deps.settings()
  const { workspace, head } = input
  if (input.baseProblem) {
    return finishReviewRun(deps.db, input.runId, {
      status: 'error',
      findingsCount: 0,
      output: input.baseProblem
    })
  }
  try {
    const result = await withReviewSlot(settings.maxConcurrent, async () => {
      const raw = await runReviewer(deps, input, settings.timeoutMs)
      const after = await readHead(workspace)
      return { raw, changed: !after || after.key !== head.key }
    })
    const verdict = parseReviewVerdict(result.raw.output, input.reviewer)
    const failure = reviewerFailureReason({
      output: result.raw.output,
      reviewer: input.reviewer,
      exitCode: result.raw.exitCode,
      verdict,
      expected: { headSha: head.sha, files: input.changedFiles }
    })
    if (result.changed) {
      return finishReviewRun(deps.db, input.runId, {
        status: 'error',
        findingsCount: 0,
        output:
          'The checkout changed while the reviewer ran (a read-only reviewer must not change it). The review is not trusted.'
      })
    }
    if (result.raw.timedOut) {
      return finishReviewRun(deps.db, input.runId, {
        status: 'error',
        findingsCount: 0,
        output: `The review did not finish within ${Math.round(settings.timeoutMs / 1000)} seconds.\n${tailLines(result.raw.output, 20)}`
      })
    }
    if (failure || verdict.kind === 'unreadable') {
      return finishReviewRun(deps.db, input.runId, {
        status: 'error',
        findingsCount: 0,
        output: `${failure ?? 'the reviewer gave no verdict'}\n${tailLines(result.raw.output, 30)}`
      })
    }
    return finishReviewRun(deps.db, input.runId, {
      status: verdict.kind === 'clean' ? 'clean' : 'findings',
      findingsCount: verdict.kind === 'clean' ? 0 : verdict.count,
      output: findingsText(result.raw.output, settings.outputLines)
    })
  } catch (error) {
    return finishReviewRun(deps.db, input.runId, {
      status: 'error',
      findingsCount: 0,
      output: error instanceof Error ? error.message : String(error)
    })
  }
}

/**
 * Runs the review of one head to the end, records it and tells the worker. A run that errored is
 * retried here, up to REVIEWER_GATE_MAX_ERRORS_PER_HEAD runs; a reviewer that still cannot run
 * escalates to the coordinator and the worker is told to wait (BAD-820). Never throws.
 */
export async function runReview(deps: ReviewGateDeps, input: ReviewInput): Promise<void> {
  try {
    await runReviewToEnd(deps, input)
  } catch (error) {
    // BAD-1530: the database closed under it (Orca quitting). The next start reruns the review.
    console.warn('[reviewer-gate] a review ended without a result', error)
  }
}

async function runReviewToEnd(deps: ReviewGateDeps, input: ReviewInput): Promise<void> {
  const { request } = input
  let record = await attemptReview(deps, input)
  for (
    let run = 1;
    record.status === 'error' && run < REVIEWER_GATE_MAX_ERRORS_PER_HEAD;
    run += 1
  ) {
    record = await attemptReview(deps, { ...input, runId: input.startAgain() })
  }
  if (record.status === 'error') {
    try {
      setReviewEscalated(deps.db, request.taskId, true)
      await deps.escalate?.({
        taskId: request.taskId,
        dispatchId: request.dispatchId,
        text: reviewEscalationText({
          taskId: request.taskId,
          run: record,
          reason: 'errors',
          maxRounds: input.maxRounds
        })
      })
    } catch {
      // The Decision inbox row and the next done still carry it.
    }
  }
  await tellWorker(deps, request, letterFor(record, input.maxRounds))
}
