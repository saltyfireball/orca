// BAD-2251 (FORK.md "Other people's @ names no file"): what Generate PR text and Generate commit message
// read. An issue, a merged commit or a changed file may be anyone's words, so no `@path` in them names a
// file. The owner's own instructions are not part of a context and keep theirs.
import { forkInertMentions, forkInertSkills, forkMentionsAnswered } from './inert-mentions'

/** BAD-2276: Codex writes the text, or a command of the person's own that may run it. */
const mayLoadSkills = (agentId: string | undefined): boolean =>
  agentId === 'codex' || agentId === 'custom'

/** Someone else's words in a prompt for a text `agentId` writes. */
export function forkInertForWriter(text: string, agentId: string | undefined): string {
  const inert = forkInertMentions(text)
  return mayLoadSkills(agentId) ? forkInertSkills(inert) : inert
}

/** The raw answer without what `forkInertForWriter` put in, which a model may repeat. */
export function forkWriterAnswer(raw: string, agentId: string | undefined): string {
  const answer = forkMentionsAnswered(raw)
  return mayLoadSkills(agentId) ? answer.replace(/\\+u0024/g, '$') : answer
}

/** BAD-2297: what a branch, workspace or chat is named from. */
export function forkInertNamingContext<
  T extends { firstPrompt: string; assistantMessage?: string }
>(context: T, agentId: string): T {
  const { firstPrompt, assistantMessage } = context
  return {
    ...context,
    firstPrompt: forkInertForWriter(firstPrompt, agentId),
    ...(assistantMessage === undefined
      ? {}
      : { assistantMessage: forkInertForWriter(assistantMessage, agentId) })
  }
}

/** Shaped as `CommitMessageDraftContext`; naming that type here would close an import cycle. */
type CommitText = { branch: string | null; stagedSummary: string; stagedPatch: string }

export function forkInertCommitContext<T extends CommitText>(context: T, agentId: string): T {
  const inert = (text: string) => forkInertForWriter(text, agentId)
  return {
    ...context,
    branch: context.branch && inert(context.branch),
    stagedSummary: inert(context.stagedSummary),
    stagedPatch: inert(context.stagedPatch)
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

export function forkInertPullRequestContext<T extends PullRequestText>(
  context: T,
  agentId: string
): T {
  const inert = (text: string) => forkInertForWriter(text, agentId)
  const issue = context.linkedIssueDetails
  return {
    ...context,
    branch: context.branch && inert(context.branch),
    // A first draft may repeat the issue, so a second run reads the outsider's words from here too.
    currentTitle: inert(context.currentTitle),
    currentBody: inert(context.currentBody),
    commitSummary: inert(context.commitSummary),
    changeSummary: inert(context.changeSummary),
    patch: inert(context.patch),
    ...(issue
      ? {
          linkedIssueDetails: {
            ...issue,
            title: inert(issue.title),
            description: inert(issue.description)
          }
        }
      : {})
  }
}
