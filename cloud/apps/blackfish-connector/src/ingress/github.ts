// GitHub App webhooks (X-GitHub-Event) as source events, and the installation lifecycle.
import type { IngressEvent, SourceMessage } from '../events'
import { mentions } from '../events'
import { defined, id, label, link, quoted, record } from './shape'

export type GitHubInstallationChange =
  | { kind: 'created'; installationId: string; installerId: string; accountLogin: string }
  | { kind: 'deleted'; installationId: string }

export type GitHubRead = {
  installationId: string | null
  installation?: GitHubInstallationChange
  events: IngressEvent[]
}

type Base = {
  installationId: string
  repoId: string
  fullName: string
  number: number | null
  actorId: string
  actor: string | undefined
  deliveryId: string
  isPull: boolean
  // BAD-1917: GitHub said the repository is public; anything else counts as private.
  repoOpen: boolean
}

// Events whose text a person wrote, which a bot conversation may take (BAD-1893).
const MESSAGE_EVENTS = new Set([
  'comment',
  'review',
  'review_comment',
  'issue_opened',
  'pr_opened',
  'mentioned'
])
// BAD-1960. A run that ended like this failed. Cancelled, action_required (a run waiting for its
// approval, such as an outside contributor's), stale and startup_failure are not a CI failure.
const FAILED = new Set(['failure', 'timed_out'])

/** Reads one webhook; `mentionNames` are the handles an @mention of the app is written with. */
export function readGitHub(
  eventName: string,
  deliveryId: string,
  payload: unknown,
  mentionNames: readonly string[]
): GitHubRead {
  const body = record(payload)
  const installationId = id(record(body.installation).id) ?? null
  const action = typeof body.action === 'string' ? body.action : ''
  const sender = record(body.sender)
  if (eventName === 'installation' && installationId) {
    const installerId = id(sender.id)
    if (action === 'created' && installerId) {
      const accountLogin = label(record(record(body.installation).account).login) ?? ''
      return {
        installationId,
        installation: { kind: 'created', installationId, installerId, accountLogin },
        events: []
      }
    }
    if (action === 'deleted') {
      return { installationId, installation: { kind: 'deleted', installationId }, events: [] }
    }
  }
  const repository = record(body.repository)
  const repoId = id(repository.id)
  const fullName = label(repository.full_name)
  const actorId = id(sender.id)
  if (!installationId || !repoId || !fullName || !actorId) {
    return { installationId, events: [] }
  }
  const base = (number: number | null): Base => ({
    installationId,
    repoId,
    fullName,
    number,
    actorId,
    actor: label(sender.login),
    deliveryId,
    repoOpen: repository.private === false,
    isPull:
      Object.keys(record(body.pull_request)).length > 0 ||
      Object.keys(record(record(body.issue).pull_request)).length > 0
  })
  const issue = record(body.issue)
  const pull = record(body.pull_request)
  const comment = record(body.comment)
  const review = record(body.review)
  const out: IngressEvent[] = []
  const add = (event: string, from: Base, extra: Extra = {}) => {
    const mentioned =
      extra.text !== undefined && mentionNames.length > 0 && mentions(extra.text, mentionNames)
    out.push(sourceEvent(event, from, extra, mentioned))
    if (mentioned && event !== 'mentioned') {
      out.push(sourceEvent('mentioned', from, extra, mentioned))
    }
  }
  const number = (value: unknown): number | null =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
  switch (eventName) {
    case 'issues': {
      const at = base(number(issue.number))
      const text = quoted(
        [issue.title, issue.body].filter((part) => typeof part === 'string' && part).join('\n\n')
      )
      const url = link(issue.html_url)
      if (action === 'opened') {
        add('issue_opened', at, { text, url })
      } else if (action === 'closed') {
        add('issue_closed', at, { url })
      } else if (action === 'labeled') {
        add('labeled', at, { url, label: label(record(body.label).name) })
      } else if (action === 'assigned') {
        add('assigned', at, { url })
      }
      break
    }
    case 'issue_comment': {
      if (action === 'created') {
        add('comment', base(number(issue.number)), {
          text: quoted(comment.body),
          url: link(comment.html_url)
        })
      }
      break
    }
    case 'pull_request': {
      const at = base(number(pull.number))
      const url = link(pull.html_url)
      const head = record(pull.head)
      const mergeCheck = { number: at.number }
      if (action === 'opened' || action === 'reopened') {
        const headSha =
          typeof head.sha === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head.sha)
            ? head.sha
            : undefined
        const headRef = label(head.ref)
        const pr =
          at.number && headSha && headRef
            ? defined({
                repoId,
                number: at.number,
                headRef,
                headSha,
                headRepoId: id(record(head.repo).id)
              })
            : undefined
        add('pr_opened', at, {
          url,
          mergeCheck,
          pr,
          text: quoted(
            [pull.title, pull.body].filter((part) => typeof part === 'string' && part).join('\n\n')
          )
        })
      } else if (action === 'synchronize') {
        add('pr_pushed', at, { url, mergeCheck })
      } else if (action === 'edited' && record(record(body.changes).base).ref) {
        // BAD-2367: moved to another base. No rule names this event; it only asks for the conflict.
        add('pr_base_changed', at, { url, mergeCheck })
      } else if (action === 'closed') {
        add(pull.merged === true ? 'pr_merged' : 'pr_closed', at, {
          url,
          // A merge moves the base branch under every other pull request.
          ...(pull.merged === true ? { mergeCheck: { number: null } } : {})
        })
      } else if (action === 'ready_for_review') {
        add('pr_ready', at, { url })
      } else if (action === 'review_requested') {
        add('review_requested', at, { url })
      } else if (action === 'labeled') {
        add('labeled', at, { url, label: label(record(body.label).name) })
      } else if (action === 'assigned') {
        add('assigned', at, { url })
      }
      break
    }
    case 'pull_request_review': {
      if (action === 'submitted') {
        add('review', base(number(pull.number)), {
          text: quoted(review.body),
          url: link(review.html_url)
        })
      }
      break
    }
    case 'pull_request_review_comment': {
      if (action === 'created') {
        add('review_comment', base(number(pull.number)), {
          text: quoted(comment.body),
          url: link(comment.html_url)
        })
      }
      break
    }
    case 'workflow_run': {
      const run = record(body.workflow_run)
      const runId = id(run.id)
      if (action !== 'completed' || !runId) {
        break
      }
      const url = link(run.html_url)
      const name = label(run.name)
      const conclusion = typeof run.conclusion === 'string' ? run.conclusion : ''
      const pulls = Array.isArray(run.pull_requests) ? run.pull_requests.map(record) : []
      add('workflow_finished', base(null), {
        url,
        run: runId,
        text: name,
        // BAD-2300: CI of a branch with no pull request, as a base branch has after a direct push.
        ...(run.event === 'push' && pulls.length === 0 ? { mergeCheck: { number: null } } : {})
      })
      // BAD-1941, narrowed by BAD-1960. ci_failed: a run that failed or timed out, on a pull request's
      // commit or any other (a push's, a dispatched run's), naming the run and how it ended. Only a run
      // of the repository's own code: a run whose head is in another repository (an outside
      // contributor's fork) is not one, so its pull request cannot start the owner's agents on its
      // branch. The desktop also takes it only from the owner or a member.
      const ownHead = id(record(run.head_repository).id) === repoId
      const failed = FAILED.has(conclusion) && ownHead
      const failure = {
        url,
        text: label(`${name ?? 'A workflow run'}: ${conclusion}`),
        ...failureOnce(repoId, runId, run),
        ci: failedRun(repoId, run)
      }
      for (const linked of pulls) {
        const at = base(number(linked.number))
        if (!at.number) {
          continue
        }
        add('ci_finished', at, { url })
        if (conclusion === 'success') {
          add('ci_passed', at, { url })
        } else if (failed) {
          add('ci_failed', at, failure)
        }
      }
      // A rule with no subject= hears the commit once: every ci_failed of one delivery shares its key.
      if (failed) {
        add('ci_failed', base(null), failure)
      }
      break
    }
  }
  return { installationId, events: out }
}

// BAD-2024. A run that no push or pull request started (a schedule, a dispatch) is its own failure:
// main that has not moved meets a new one on the same commit, so it is keyed by the run.
const OWN_RUN_EVENTS = new Set(['schedule', 'workflow_dispatch', 'repository_dispatch'])

/**
 * The key a ci_failed is routed once under (oncePer): the first failing run on a commit for a push's
 * or pull request's runs (BAD-1941), and each scheduled or dispatched run on its own (BAD-2024). A
 * re-delivery of one run, or a re-run attempt of it, carries the same key and starts nothing new.
 */
function failureOnce(
  repoId: string,
  runId: string,
  run: Record<string, unknown>
): { oncePer?: string } {
  if (typeof run.event === 'string' && OWN_RUN_EVENTS.has(run.event)) {
    return { oncePer: `ci_failed:${repoId}:run:${runId}` }
  }
  const headSha =
    typeof run.head_sha === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(run.head_sha)
      ? run.head_sha
      : undefined
  return headSha ? { oncePer: `ci_failed:${repoId}:${headSha}` } : {}
}

/**
 * BAD-2031. The failed run's workflow and commit, and whether a dispatch started it: an agent that
 * answers a failure by dispatching the workflow again makes a new run (a new oncePer key), so the
 * machine counts a rule's starts on one workflow and commit and holds the rule past a few.
 */
const CI_BRANCH = /^[\w./@+#=,-]{1,255}$/

function failedRun(repoId: string, run: Record<string, unknown>): IngressEvent['quote']['ci'] {
  const workflowId = id(run.workflow_id)
  const headSha =
    typeof run.head_sha === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(run.head_sha)
      ? run.head_sha
      : undefined
  if (!workflowId || !headSha || !/^\d{1,32}$/.test(workflowId) || !/^\d{1,32}$/.test(repoId)) {
    return undefined
  }
  const dispatched = run.event === 'workflow_dispatch' || run.event === 'repository_dispatch'
  // BAD-2052: the branch, so the machine can count a rule's starts on failures its own agent pushed.
  const headBranch =
    typeof run.head_branch === 'string' && CI_BRANCH.test(run.head_branch)
      ? run.head_branch
      : undefined
  return {
    repoId,
    workflowId,
    headSha,
    ...(headBranch ? { headBranch } : {}),
    ...(dispatched ? { dispatched: true as const } : {})
  }
}

type Extra = Partial<Pick<IngressEvent['match'], 'text' | 'label' | 'run'>> & {
  url?: string | undefined
  pr?: IngressEvent['quote']['pr']
  ci?: IngressEvent['quote']['ci']
  oncePer?: string
  mergeCheck?: IngressEvent['mergeCheck']
}

function sourceEvent(event: string, at: Base, extra: Extra, mentioned = false): IngressEvent {
  const place = `github:${at.installationId}:${at.repoId}`
  const subject = at.number ? `${at.fullName}#${at.number}` : undefined
  const subjectRef = at.number ? `${place}:${at.number}` : undefined
  return {
    source: 'github',
    workspaceId: at.installationId,
    match: defined({
      source: 'github' as const,
      event,
      actorId: at.actorId,
      in: at.fullName,
      inRef: place,
      subject,
      subjectRef,
      text: extra.text,
      label: extra.label,
      run: extra.run
    }),
    quote: defined({
      key: `${at.deliveryId}:${event}`.slice(0, 256),
      actorId: at.actorId,
      subject,
      occurredAt: Date.now(),
      actor: at.actor,
      place: at.fullName,
      url: extra.url,
      text: extra.text,
      pr: extra.pr,
      ci: extra.ci
    }),
    conversationId:
      `${at.installationId}:${at.repoId}:${at.number ?? `run-${extra.run ?? at.deliveryId}`}`.slice(
        0,
        128
      ),
    container: { id: at.repoId, open: at.repoOpen },
    ...(extra.oncePer ? { oncePer: extra.oncePer } : {}),
    ...(extra.mergeCheck ? { mergeCheck: extra.mergeCheck } : {}),
    ...(at.number && extra.text && MESSAGE_EVENTS.has(event)
      ? {
          message: {
            key: at.deliveryId,
            text: extra.text,
            mentioned,
            target: {
              source: 'github',
              installationId: at.installationId,
              fullName: at.fullName,
              number: at.number
            },
            place: { kind: at.isPull ? 'pull_request' : 'issue', id: subject! }
          } satisfies SourceMessage
        }
      : {})
  }
}
