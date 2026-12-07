// Reviewer gate (BAD-683, BAD-820, FORK.md): running one review to its end. A run that is not a
// review (the reviewing tool's sandbox failed, empty output, no verdict) is an error, retried here,
// never a finding.
import { createHash } from 'node:crypto'
import {
  cleanLetter,
  exhaustedLetter,
  findingsLetter,
  findingsText,
  parseReviewVerdict,
  REVIEWER_GATE_MAX_ERRORS_PER_HEAD,
  reviewCommandLine,
  reviewErrorLetter,
  reviewEscalationText,
  type ReviewAgent,
  type ReviewRunRecord
} from '../../../shared/fork/reviewer-gate'
import { reviewerFailureReason } from '../../../shared/fork/reviewer-gate-failure'
import {
  refName,
  reviewBaseCandidates,
  reviewBaseProblem,
  type ReviewBase
} from '../../../shared/fork/reviewer-gate-base'
import { tailLines } from '../../../shared/fork/completion-contract'
import { notifyForkInboxSourceChanged } from '../idle-recovery/idle-recovery-sources'
import {
  finishReviewRun,
  setReviewEscalated,
  setReviewWorkerTold,
  type ReviewWorkerTold
} from './reviewer-store'
import type { ReviewGateDeps, ReviewGateRequest, ReviewWorkspace } from './reviewer-gate'

// BAD-1529 (round 2): the commit, then hashes of the status, the diff and every untracked file's
// contents, so the output stays a few lines (the runner keeps only its tail) and an edit to an
// untracked file is a new head.
const HEAD_COMMAND = [
  'git rev-parse HEAD',
  'git status --porcelain=v1 -uall 2>&1 | git hash-object --stdin',
  'git diff HEAD 2>&1 | git hash-object --stdin',
  'git ls-files --others --exclude-standard 2>&1 | git hash-object --stdin-paths 2>&1 | git hash-object --stdin'
].join(' && ')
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

export type Head = { sha: string; key: string }

export async function readHead(workspace: ReviewWorkspace): Promise<Head | null> {
  const raw = await workspace.runner(workspace.target, HEAD_COMMAND, 60_000)
  const sha = raw.output.split('\n')[0]?.trim() ?? ''
  if (raw.exitCode !== 0 || !/^[0-9a-f]{40,64}$/u.test(sha)) {
    return null
  }
  return { sha, key: createHash('sha1').update(raw.output).digest('hex') }
}

/** One git read in the checkout; empty when it fails (no record, no upstream, detached HEAD). */
async function gitRead(workspace: ReviewWorkspace, command: string): Promise<string> {
  const run = await workspace.runner(workspace.target, command, 60_000)
  return run.exitCode === 0 ? run.output.trim() : ''
}

/** BAD-1547: the review's base, or why there is none Orca will review against. */
export type ReviewBaseRead = { base: ReviewBase | null; problem: string | null }

/**
 * BAD-1529, BAD-1547: the commit the review starts from, the merge base of the head with the
 * commit Orca recorded when it created the branch (in its own workspace record, so a worker that
 * made its own branch with `git checkout -b` is still reviewed from it), else with the project's
 * base ref setting, else with the default remote's HEAD. Nothing in the checkout's config or reflog
 * is read: the agent under review can write them. A base that is the head itself is a problem.
 */
export async function readReviewBase(
  workspace: ReviewWorkspace,
  headSha: string
): Promise<ReviewBaseRead> {
  const baseAt = async (ref: string, target: string): Promise<ReviewBaseRead | null> => {
    const sha = await gitRead(workspace, `git merge-base HEAD ${target}`)
    if (!/^[0-9a-f]{40,64}$/u.test(sha)) {
      return null
    }
    const base = { ref, sha }
    return { base, problem: reviewBaseProblem(base, headSha) }
  }
  const recorded = workspace.creationBase
  const fromRecord = recorded
    ? await baseAt(refName(recorded.ref) ?? 'recorded-base', recorded.sha)
    : null
  if (fromRecord) {
    return fromRecord
  }
  // One at a time: an SSH workspace gets one channel, not several.
  const remoteHead = await gitRead(
    workspace,
    'git symbolic-ref -q --short refs/remotes/origin/HEAD'
  )
  for (const ref of reviewBaseCandidates({ repoBaseRef: workspace.repoBaseRef, remoteHead })) {
    const found = await baseAt(ref, ref)
    if (found) {
      return found
    }
  }
  return { base: null, problem: null }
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
    `git diff --name-only ${base.sha} | wc -l`,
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
      const command = reviewCommandLine({
        template: input.template,
        prompt: input.prompt,
        model: input.model,
        platform: deps.platform ?? process.platform
      })
      const raw = await workspace.runner(workspace.target, command, settings.timeoutMs)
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
