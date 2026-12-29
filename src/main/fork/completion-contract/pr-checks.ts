// Completion contract (BAD-676, FORK.md): `--require-pr-checks`. At the moment the worker reports
// done, the pull request of the workspace's branch must be at the commit the workspace has checked out
// (pushed, not just committed), open or merged there (BAD-2232), and every required check on that
// commit green. A check still running is "pending", not a failure, and so is a required check that has
// not reported, or no check at all in the first minutes after the push (BAD-2181). Reads go through gh
// in the workspace; a push after the Task settled is judged by the later-push watch (later-push-watch.ts).
import type { ForkDoneCheckResult } from '../../../shared/fork/completion-contract'
import { tailLines } from '../../../shared/fork/completion-contract'
import {
  FORK_REQUIRED_CHECK_REF_FIELDS,
  FORK_REQUIRED_CHECK_RULE_FIELDS,
  forkRequiredCheckNames,
  forkRequirementsMet,
  forkUnreportedChecks
} from '../required-checks/required-checks'
import { errorMessage } from '#shared/errors/error-message'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import { CHECKS_START_MS, checksMayStillStart } from './pr-checks-settle'
import { findPr, PR_URL, type PrView } from './pr-lookup'

export const PR_CHECKS_LABEL = 'pr-checks'

/** gh and git in the worker's workspace; each resolves stdout and rejects when the command fails. */
export type PrChecksPort = {
  gh: (args: string[]) => Promise<string>
  git: (args: string[]) => Promise<string>
  /** The GitHub repository a remote's URL names; null for any other host. */
  repositoryOf: (remoteUrl: string) => Promise<GitHubRepositoryIdentity | null>
}

type CheckLine = { name: string; state: 'pass' | 'fail' | 'pending' }

const BRANCH = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/u
const GREEN = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const PENDING_STATES = new Set(['PENDING', 'EXPECTED'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** The checks of `gh pr view --json statusCheckRollup`, each pass, fail or pending. */
export function rollupChecks(rollup: unknown): CheckLine[] {
  if (!Array.isArray(rollup)) {
    return []
  }
  return rollup.flatMap((item): CheckLine[] => {
    const row = asRecord(item)
    if (!row) {
      return []
    }
    const name = String(row.name ?? row.context ?? 'check')
    // A StatusContext has a state; a CheckRun has a status and, once completed, a conclusion.
    if (typeof row.state === 'string' && row.status === undefined) {
      const state = row.state.toUpperCase()
      return [
        {
          name,
          state: state === 'SUCCESS' ? 'pass' : PENDING_STATES.has(state) ? 'pending' : 'fail'
        }
      ]
    }
    if (String(row.status ?? '').toUpperCase() !== 'COMPLETED') {
      return [{ name, state: 'pending' }]
    }
    return [
      { name, state: GREEN.has(String(row.conclusion ?? '').toUpperCase()) ? 'pass' : 'fail' }
    ]
  })
}

/** `gh pr checks --required --json name,bucket`; null when gh gave nothing usable. */
export function requiredChecks(stdout: string): CheckLine[] | null {
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!Array.isArray(data)) {
    return null
  }
  return data.flatMap((item): CheckLine[] => {
    const row = asRecord(item)
    if (!row) {
      return []
    }
    const bucket = String(row.bucket ?? '').toLowerCase()
    return [
      {
        name: String(row.name ?? 'check'),
        state:
          bucket === 'pass' || bucket === 'skipping'
            ? 'pass'
            : bucket === 'pending'
              ? 'pending'
              : 'fail'
      }
    ]
  })
}

/** gh exits non-zero while checks fail or run; its JSON is still on stdout of the error. */
function stdoutOfFailure(error: unknown): string {
  const out = asRecord(error)?.stdout
  return typeof out === 'string' ? out : ''
}

function result(
  ok: boolean,
  output: string,
  pending = false,
  pr?: { headSha: string; prNumber: number; prUrl?: string }
): ForkDoneCheckResult {
  return {
    check: PR_CHECKS_LABEL,
    ok,
    exitCode: ok ? 0 : 1,
    output,
    durationMs: 0,
    ...(pending ? { pending: true } : {}),
    ...pr
  }
}

const REQUIRED_CHECKS_QUERY = `query($owner: String!, $repo: String!, $base: String!) {
  repository(owner: $owner, name: $repo) { ref(qualifiedName: $base) {
    ${FORK_REQUIRED_CHECK_REF_FIELDS}
    rules(first: 50) { nodes { parameters { ${FORK_REQUIRED_CHECK_RULE_FIELDS} } } }
  } }
}`

/** A pull request's head and the checks that judge it, as gh reports them now. */
export type PrHeadRead = {
  number: number
  url: string | null
  merged: boolean
  head: string
  scope: 'required' | 'all'
  failed: string[]
  pending: string[]
  green: number
  /** No check has reported, and the push is too recent to say none will. */
  starting?: boolean
}

export async function readPrHeadChecks(port: PrChecksPort, pr: PrView): Promise<PrHeadRead> {
  const { view, number, head } = pr
  let lines: CheckLine[] | null = null
  try {
    lines = requiredChecks(
      await port.gh(['pr', 'checks', ...pr.selector, '--required', '--json', 'name,bucket'])
    )
  } catch (error) {
    lines = requiredChecks(stdoutOfFailure(error))
  }
  // A repository with no required checks (or an older gh) falls back to every check on the commit.
  const scope = lines && lines.length > 0 ? 'required' : 'all'
  const checks = lines && lines.length > 0 ? lines : rollupChecks(view.statusCheckRollup)
  const failed = checks.filter((check) => check.state === 'fail').map((check) => check.name)
  const unreported = failed.length > 0 ? [] : await unreportedRequired(port, pr, checks)
  const running = checks.filter((check) => check.state === 'pending').map((check) => check.name)
  const pending = [...running, ...unreported]
  const starting =
    checks.length === 0 &&
    unreported.length === 0 &&
    (await checksMayStillStart(port, {
      number,
      head,
      branch: String(view.headRefName ?? ''),
      openedAt: String(view.mergedAt || view.createdAt || '')
    }))
  return {
    number,
    url: pr.url,
    merged: pr.state === 'MERGED',
    head,
    scope,
    failed,
    pending,
    green: checks.length - failed.length - running.length,
    ...(starting ? { starting } : {})
  }
}

/** Required checks with no report yet. When GitHub blocks the merge and will not say what it
 *  requires, one unnamed entry stands for them, unless a review explains the block. A merged pull
 *  request has no merge state to fall back on, so there the entry stands whenever the rules are unread. */
async function unreportedRequired(
  port: PrChecksPort,
  { view, state }: PrView,
  checks: readonly CheckLine[]
): Promise<string[]> {
  const merged = state === 'MERGED'
  const mergeState =
    !merged && typeof view.mergeStateStatus === 'string' ? view.mergeStateStatus : null
  const [, host, owner, repo] = PR_URL.exec(String(view.url ?? '')) ?? []
  const rows = [...checks, ...rollupChecks(view.statusCheckRollup)]
  const base = String(view.baseRefName ?? '')
  const unread = (why: string): string =>
    `the checks that base branch "${base}" requires (GitHub did not say: ${why})`
  if (!host || !owner || !repo) {
    return merged ? [unread('the pull request has no readable URL')] : []
  }
  if (forkRequirementsMet(mergeState)) {
    return []
  }
  let why = 'the branch is gone, or this login cannot read it'
  try {
    const reply = asRecord(
      JSON.parse(
        await port.gh([
          'api',
          'graphql',
          '--hostname',
          host,
          '-f',
          `query=${REQUIRED_CHECKS_QUERY}`,
          '-f',
          `owner=${owner}`,
          '-f',
          `repo=${repo}`,
          '-f',
          `base=refs/heads/${base}`
        ])
      )
    )
    const ref = asRecord(asRecord(reply?.data)?.repository)?.ref
    if (asRecord(ref)) {
      return forkUnreportedChecks(forkRequiredCheckNames(ref), rows, mergeState)
    }
  } catch (error) {
    why = tailLines(errorMessage(error), 1)
  }
  if (merged) {
    return [unread(why)]
  }
  const reviewBlocks =
    view.reviewDecision === 'REVIEW_REQUIRED' || view.reviewDecision === 'CHANGES_REQUESTED'
  return mergeState === 'BLOCKED' && !reviewBlocks && view.isDraft !== true
    ? ['a required check GitHub did not name (the merge is blocked)']
    : []
}

/** The pull request check of one read, as a done-check result that names the head it judged. */
export function prReadResult(read: PrHeadRead, outputLines: number): ForkDoneCheckResult {
  const pr = {
    headSha: read.head,
    prNumber: read.number,
    ...(read.url ? { prUrl: read.url } : {})
  }
  const summary = `Pull request #${read.number}${read.merged ? ' (merged)' : ''} at ${read.head.slice(0, 10)}, ${read.scope} checks: ${read.green} green, ${read.failed.length} failed, ${read.pending.length} running or not reported.`
  if (read.failed.length > 0) {
    return result(
      false,
      tailLines(`${summary}\nFailed: ${read.failed.join(', ')}`, outputLines),
      false,
      pr
    )
  }
  if (read.pending.length > 0) {
    return result(
      false,
      tailLines(`${summary}\nRunning or not reported: ${read.pending.join(', ')}`, outputLines),
      true,
      pr
    )
  }
  if (read.starting) {
    return result(
      false,
      `${summary}\nNo check has reported on this commit yet. Orca gives the first one ${CHECKS_START_MS / 60_000} minutes from the push: wait that long, then report done again. With still no check then, it passes.`,
      true,
      pr
    )
  }
  return read.green === 0
    ? { ...result(true, `${summary}\nNo checks reported.`, false, pr), noChecks: true }
    : result(true, summary, false, pr)
}

export async function evaluatePrChecks(
  port: PrChecksPort,
  branch: string | null,
  outputLines: number
): Promise<ForkDoneCheckResult> {
  const started = Date.now()
  const done = (value: ForkDoneCheckResult): ForkDoneCheckResult => ({
    ...value,
    durationMs: Date.now() - started
  })
  if (!branch || !BRANCH.test(branch)) {
    return done(
      result(false, 'This workspace has no named branch, so there is no pull request to check.')
    )
  }
  let local = ''
  try {
    local = (await port.git(['rev-parse', 'HEAD'])).trim()
  } catch {
    local = ''
  }
  const found = await findPr(port, branch, local)
  if (found.kind === 'unreadable') {
    return done(result(false, `No pull request could be read for branch ${branch}${found.reason}.`))
  }
  const pr = `Pull request #${found.number}`
  const head = found.head.slice(0, 10)
  if (found.state === 'MERGED' && local !== found.head) {
    return done(
      result(
        false,
        `${pr} is already merged, at ${head}, and the workspace is at ${local.slice(0, 10) || 'a commit Orca could not read'}. A merged pull request counts only for the commit it was merged at. Open a new pull request for your latest commit, then report done again.`
      )
    )
  }
  if (found.state !== 'OPEN' && found.state !== 'MERGED') {
    return done(result(false, `${pr} is ${found.state}, not open.`))
  }
  if (local && local !== found.head) {
    return done(
      result(
        false,
        `The workspace is at ${local.slice(0, 10)} but pull request #${found.number} is at ${head}. Push your latest commit, then report done again.`
      )
    )
  }
  return done(prReadResult(await readPrHeadChecks(port, found), outputLines))
}
