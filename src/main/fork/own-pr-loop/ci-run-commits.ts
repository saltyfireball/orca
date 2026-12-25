// CI fix loop limit (BAD-2118, FORK.md "Own pull request loop limit"): the commits a CI rule's run made,
// noted while its chats work, since a run that removes its worktree leaves nothing to read when its
// push fails. Each committed journal row of a chat is seen here; only a shell call that names a git
// or worktree verb is handed on, and own-pr-loop-run.ts reads that run's worktrees.
import { isObjectValue } from '../../../shared/fork/unknown-field'
import { nativeChatToolCallScript } from '../../../shared/native-chat/tools/native-chat-tool-call-script'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { KeptRecords } from '../kept-records/kept-records'

export const CI_RUN_COMMITS_FILE_NAME = 'fork-ci-run-commits.json'
export const CI_RUN_COMMITS_KEEP_MS = 3 * 24 * 60 * 60 * 1000
const MAX_RUNS = 100
const MAX_COMMITS = 200
const MAX_REPOS = 20
const MAX_CALLS_SEEN = 500
const MOVES_COMMITS =
  /\bgit\b[^\n]*\b(?:commit|merge|rebase|cherry-pick|revert|am|pull|push|worktree)\b|\borca\b[^\n]*\bworktree\b/u

type ObserveRows = NonNullable<StructuredAgentSessionHostDeps['observeCommittedRows']>

export type CiRunCommits = {
  runId: string
  /** Newest first. */
  commits: string[]
  /** Each worktree the run worked in, and the git folder that keeps its commits once it is gone. */
  repos: Record<string, string>
  at: number
}

function isCiRunCommits(value: unknown): value is CiRunCommits {
  if (!isObjectValue(value)) {
    return false
  }
  return (
    typeof value.runId === 'string' &&
    typeof value.at === 'number' &&
    Array.isArray(value.commits) &&
    value.commits.every((sha) => typeof sha === 'string') &&
    typeof value.repos === 'object' &&
    value.repos !== null &&
    Object.values(value.repos).every((dir) => typeof dir === 'string')
  )
}

export const ciRunCommits = new KeptRecords<CiRunCommits>({
  fileName: CI_RUN_COMMITS_FILE_NAME,
  keepMs: CI_RUN_COMMITS_KEEP_MS,
  max: MAX_RUNS,
  valid: isCiRunCommits
})

export async function ciRunCommitsOf(runId: string): Promise<CiRunCommits | null> {
  return (await ciRunCommits.list()).find((record) => record.runId === runId) ?? null
}

/** Adds what a run's worktrees show now to what was noted of it. */
export async function noteCiRunCommits(
  runId: string,
  seen: Pick<CiRunCommits, 'commits' | 'repos'>
): Promise<void> {
  const before = await ciRunCommitsOf(runId)
  const isNew =
    seen.commits.some((sha) => !before?.commits.includes(sha)) ||
    Object.keys(seen.repos).some((path) => before?.repos[path] !== seen.repos[path])
  if (!isNew) {
    return
  }
  await ciRunCommits.update((records) => {
    const had = records.find((record) => record.runId === runId)
    const repos = Object.entries({ ...had?.repos, ...seen.repos }).slice(-MAX_REPOS)
    return [
      ...records.filter((record) => record !== had),
      {
        runId,
        commits: [...new Set([...seen.commits, ...(had?.commits ?? [])])].slice(0, MAX_COMMITS),
        repos: Object.fromEntries(repos),
        at: Date.now()
      }
    ]
  })
}

let watcher: ((sessionId: string) => void) | null = null
const callsSeen = new Set<string>()

export function setCiRunCallWatcher(next: ((sessionId: string) => void) | null): void {
  watcher = next
  callsSeen.clear()
}

/** Hook in structured-agent-session-host-assembly.ts, around upstream's own observer: tells the
 *  watcher of a call that may move commits, once as it starts and once as it ends. */
export function forkObserveCiRunCalls(upstream: ObserveRows): ObserveRows {
  return (sessionId, journal, rows) => {
    upstream(sessionId, journal, rows)
    if (!watcher) {
      return
    }
    for (const { itemId, body } of rows?.publication?.items ?? []) {
      if (body.kind !== 'tool-call') {
        continue
      }
      const call = `${sessionId}:${itemId}:${body.state}`
      if (
        callsSeen.has(call) ||
        !MOVES_COMMITS.test(nativeChatToolCallScript(body.name, body.input) ?? '')
      ) {
        continue
      }
      callsSeen.add(call)
      for (const oldest of callsSeen) {
        if (callsSeen.size <= MAX_CALLS_SEEN) {
          break
        }
        callsSeen.delete(oldest)
      }
      watcher(sessionId)
    }
  }
}
