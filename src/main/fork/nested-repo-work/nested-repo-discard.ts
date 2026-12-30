// BAD-2248 (FORK.md "A discard stops at a separate repository with work in it"): discarding an
// untracked folder runs `git clean -ffdx`, which deletes a clone inside it with its commits.
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import {
  nestedRepoDiscardMessage,
  nestedRepoDiscardUncheckedMessage
} from '#shared/fork/nested-repo-discard'
import type { RefusedDiscard } from '#shared/source-control/listing/source-control-discard-all-sequence'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import { gitReportedPath } from '../../git/source-control/git-pathspec'
import { forkNestedRepoWaiver } from './nested-repo-waiver'
import { readNestedRepoWork } from './nested-repo-work'

// Below the 15 s a remote window waits, so it gets the refusal and not a timeout.
const CHECK_TIMEOUT_MS = 10_000
const FOLDER_CONCURRENCY = 4

/** The selected folders holding a repository whose work a discard would lose, or that cannot be read. */
export async function forkFindNestedRepoDiscardRefusals(
  worktreePath: string,
  folders: readonly string[],
  options: GitRuntimeOptions
): Promise<RefusedDiscard[]> {
  if (folders.length === 0 || forkNestedRepoWaiver().nested) {
    return []
  }
  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const refused = await mapWithConcurrency(folders, FOLDER_CONCURRENCY, async (path) => {
    try {
      const work = await readNestedRepoWork(worktreePath, {
        wslDistro: options.wslDistro,
        signal,
        within: gitReportedPath(path, worktreePath, options).replace(/\/+$/, ''),
        nameCommits: true
      })
      return work.length > 0 ? [{ path, reason: nestedRepoDiscardMessage(path, work) }] : []
    } catch (error) {
      options.signal?.throwIfAborted()
      const reason = timeout.aborted
        ? `it took over ${CHECK_TIMEOUT_MS / 1000} seconds`
        : error instanceof Error
          ? error.message
          : String(error)
      return [{ path, reason: nestedRepoDiscardUncheckedMessage(path, reason) }]
    }
  })
  return refused.flat()
}
