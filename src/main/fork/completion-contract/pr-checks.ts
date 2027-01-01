// Completion contract (BAD-676, FORK.md): `--require-pr-checks`. At the moment the worker reports
// done, the pull request of the workspace's branch must be at the commit the workspace has checked out
// (pushed, not just committed), open or merged there (BAD-2232), and every required check on that
// commit green. A check still running is "pending", not a failure, and so is a required check that has
// not reported, or no check at all in the first minutes after the push (BAD-2181), or, with none
// required, a green list that changed a moment ago (BAD-2249). Reads go through gh in the workspace; a
// push after the Task settled is judged by the later-push watch (later-push-watch.ts).
import type { ForkDoneCheckResult } from '../../../shared/fork/completion-contract'
import { tailLines } from '../../../shared/fork/completion-contract'
import {
  FORK_REQUIRED_CHECK_REF_FIELDS,
  FORK_REQUIRED_CHECK_RULE_FIELDS,
  forkRequiredCheckNames,
  forkRequirementsMet,
  forkStackBase,
  forkUnreportedChecks
} from '../required-checks/required-checks'
import { errorMessage } from '#shared/errors/error-message'
import { isDefaultGitHubHost } from '#shared/github/repositories/repository-identity-key'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import {
  CHECKS_SETTLE_LIMIT_MS,
  CHECKS_SETTLE_MS,
  CHECKS_START_MS,
  checksMayStillFollow,
  checksMayStillStart,
  checksStillRunning,
  doneSettleKey
} from './pr-checks-settle'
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

const STACK_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    pullRequest(number: $number) { stack { baseRefName } }
  }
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
  /** None is required and all are green, but the list changed too recently to call it complete. */
  settling?: boolean
  /** Said with every verdict: what GitHub did not tell about the branch the stack lands on. */
  note?: string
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
  const stack = await stackRequirements(port, view)
  const direct = lines ?? []
  const required = [
    ...direct,
    ...latestRequired(view.statusCheckRollup, stack.names).filter(
      (check) => !direct.some((line) => line.name === check.name)
    )
  ]
  // A repository with no required checks (or an older gh) falls back to every check on the commit.
  const scope = required.length > 0 || stack.names.length > 0 ? 'required' : 'all'
  const checks = scope === 'required' ? required : rollupChecks(view.statusCheckRollup)
  const failed = checks.filter((check) => check.state === 'fail').map((check) => check.name)
  const reported = new Set(checks.map((check) => check.name))
  const unreported = [
    ...new Set([
      ...stack.names.filter((name) => !reported.has(name)),
      ...(failed.length > 0 ? [] : await unreportedRequired(port, pr, checks))
    ])
  ]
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
  if (running.length > 0) {
    checksStillRunning(doneSettleKey(pr))
  }
  const settling =
    scope === 'all' &&
    checks.length > 0 &&
    failed.length === 0 &&
    pending.length === 0 &&
    Array.isArray(view.statusCheckRollup) &&
    checksMayStillFollow(doneSettleKey(pr), view.statusCheckRollup) &&
    // An older gh does not say which checks are required; where some are, they alone decide.
    !((await requiredNames(port, view)).names ?? []).length
  return {
    number,
    url: pr.url,
    merged: pr.state === 'MERGED',
    head,
    scope,
    failed,
    pending,
    green: checks.length - failed.length - running.length,
    ...(starting ? { starting } : {}),
    ...(settling ? { settling } : {}),
    ...(stack.note ? { note: stack.note } : {})
  }
}

/**
 * BAD-2372. What the branch a stack lands on requires, for a pull request built on another one: GitHub
 * requires nothing on the branch below, and calls the merge clean there. Empty for any other pull
 * request. What cannot be read is said in `note` and holds nothing, since it may never become readable.
 */
async function stackRequirements(
  port: PrChecksPort,
  view: PrView['view']
): Promise<{ names: string[]; note?: string }> {
  const [, host, owner, repo, number] = PR_URL.exec(String(view.url ?? '')) ?? []
  if (!host || !isDefaultGitHubHost(host)) {
    return { names: [] }
  }
  const unread = (what: string, why: string): { names: string[]; note: string } => ({
    names: [],
    note: `GitHub did not say ${what} (${why}), so a check required there may be missing or red.`
  })
  let repository: Record<string, unknown> | null = null
  let refused = ''
  try {
    const variables = ['-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`]
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${STACK_QUERY}`, ...variables]
    repository = repositoryOfReply(await port.gh(args))
    refused = asRecord(repository?.pullRequest) ? '' : 'it gave no pull request'
  } catch (error) {
    // gh fails when only the stack is refused; the rest of the answer is still on stdout.
    repository = repositoryOfReply(stdoutOfFailure(error))
    refused = tailLines(errorMessage(error), 1) || 'gh failed'
  }
  if (refused) {
    // A pull request on the default branch lands there, in a stack or not.
    return asRecord(repository?.defaultBranchRef)?.name === view.baseRefName
      ? { names: [] }
      : unread('whether this pull request is in a stack', refused)
  }
  const base = forkStackBase(asRecord(repository?.pullRequest)?.stack)
  if (!base || base === view.baseRefName) {
    return { names: [] }
  }
  const { names, why } = await requiredNames(port, { ...view, baseRefName: base })
  return names ? { names } : unread(`what "${base}", where this stack lands, requires`, why)
}

function repositoryOfReply(stdout: string): Record<string, unknown> | null {
  try {
    return asRecord(asRecord(asRecord(JSON.parse(stdout))?.data)?.repository)
  } catch {
    return null
  }
}

/** The newest run of each named check, per workflow: a rerun replaces the run before it. */
function latestRequired(rollup: unknown, names: readonly string[]): CheckLine[] {
  const latest = new Map<string, { at: string; line: CheckLine }>()
  for (const item of Array.isArray(rollup) ? rollup : []) {
    const [line] = rollupChecks([item])
    if (!line || !names.includes(line.name)) {
      continue
    }
    const row = asRecord(item)
    const key = JSON.stringify([line.name, row?.workflowName ?? ''])
    const at = String(row?.startedAt ?? '')
    const kept = latest.get(key)
    if (!kept || at >= kept.at) {
      latest.set(key, { at, line })
    }
  }
  return [...latest.values()].map(({ line }) => line)
}

/** The checks the base branch's rules require; without `names` GitHub did not say, and `why`. */
async function requiredNames(
  port: PrChecksPort,
  view: PrView['view']
): Promise<{ names?: string[]; why: string }> {
  const [, host, owner, repo] = PR_URL.exec(String(view.url ?? '')) ?? []
  if (!host) {
    return { why: 'the pull request has no readable URL' }
  }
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
          `base=refs/heads/${String(view.baseRefName ?? '')}`
        ])
      )
    )
    const ref = asRecord(asRecord(reply?.data)?.repository)?.ref
    if (asRecord(ref)) {
      return { names: forkRequiredCheckNames(ref), why: '' }
    }
  } catch (error) {
    return { why: tailLines(errorMessage(error), 1) }
  }
  return { why: 'the branch is gone, or this login cannot read it' }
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
  const rows = [...checks, ...rollupChecks(view.statusCheckRollup)]
  const unread = (why: string): string =>
    `the checks that base branch "${String(view.baseRefName ?? '')}" requires (GitHub did not say: ${why})`
  if (!PR_URL.test(String(view.url ?? ''))) {
    return merged ? [unread('the pull request has no readable URL')] : []
  }
  if (forkRequirementsMet(mergeState)) {
    return []
  }
  const { names, why } = await requiredNames(port, view)
  if (names) {
    return forkUnreportedChecks(names, rows, mergeState)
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
  const counts = `Pull request #${read.number}${read.merged ? ' (merged)' : ''} at ${read.head.slice(0, 10)}, ${read.scope} checks: ${read.green} green, ${read.failed.length} failed, ${read.pending.length} running or not reported.`
  const summary = read.note ? `${counts}\n${read.note}` : counts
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
  if (read.settling) {
    return result(
      false,
      `${summary}\nThis repository requires no check, and the list of checks changed less than ${CHECKS_SETTLE_MS / 1000} seconds ago, so another one can still start. Orca waits until the list has stayed the same for ${CHECKS_SETTLE_MS / 1000} seconds, at most ${CHECKS_SETTLE_LIMIT_MS / 60_000} minutes: wait a minute, then report done again.`,
      true,
      pr
    )
  }
  const passed =
    read.green === 0
      ? { ...result(true, `${summary}\nNo checks reported.`, false, pr), noChecks: true }
      : result(true, summary, false, pr)
  return read.note ? { ...passed, note: read.note } : passed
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
