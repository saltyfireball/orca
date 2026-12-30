// BAD-2251 (FORK.md "Other people's @ names no file"): what Generate PR text and Generate commit message
// read. An issue, a merged commit or a changed file may be anyone's words, so no `@path` in them names a
// file. The owner's own instructions are not part of a context and keep theirs.
import { forkInertMentions } from './inert-mentions'

/** Shaped as `CommitMessageDraftContext`; naming that type here would close an import cycle. */
type CommitText = { branch: string | null; stagedSummary: string; stagedPatch: string }

export function forkInertCommitContext<T extends CommitText>(context: T): T {
  return {
    ...context,
    branch: context.branch && forkInertMentions(context.branch),
    stagedSummary: forkInertMentions(context.stagedSummary),
    stagedPatch: forkInertMentions(context.stagedPatch)
  }
}

/** Shaped as `PullRequestDraftContext`, for the same reason. */
type PullRequestText = {
  branch: string | null
  currentTitle: string
  currentBody: string
  commitSummary: string
  changeSummary: string
  patch: string
  linkedIssueDetails?: { title: string; description: string } | null
}

export function forkInertPullRequestContext<T extends PullRequestText>(context: T): T {
  const issue = context.linkedIssueDetails
  return {
    ...context,
    branch: context.branch && forkInertMentions(context.branch),
    // A first draft may repeat the issue, so a second run reads the outsider's words from here too.
    currentTitle: forkInertMentions(context.currentTitle),
    currentBody: forkInertMentions(context.currentBody),
    commitSummary: forkInertMentions(context.commitSummary),
    changeSummary: forkInertMentions(context.changeSummary),
    patch: forkInertMentions(context.patch),
    ...(issue
      ? {
          linkedIssueDetails: {
            ...issue,
            title: forkInertMentions(issue.title),
            description: forkInertMentions(issue.description)
          }
        }
      : {})
  }
}
