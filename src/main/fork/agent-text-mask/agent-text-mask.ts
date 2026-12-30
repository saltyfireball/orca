// BAD-2257 (FORK.md "What has keys taken out before it leaves"): the words an agent sends to Linear,
// Jira, GitHub, GitLab or another review host through Orca's runtime have keys and login tokens
// taken out, at the one place every such call passes. A person's window or phone sends them as typed.
import { redactPostFields } from '#shared/connectors/connector-post-redaction'
import { isPersonRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'

/** The calls that write words other people read. agent-text-mask.test.ts fails for one left out. */
export const FORK_MASKED_WRITES: ReadonlySet<string> = new Set([
  'linear.createIssue',
  'linear.updateIssue',
  'linear.addIssueComment',
  'linear.createProject',
  'linear.saveIssue',
  'linear.issueAddComment',
  'linear.commentEdit',
  'linear.issueAttachLink',
  'linear.issueCreate',
  'jira.createIssue',
  'jira.updateIssue',
  'jira.addIssueComment',
  'github.createIssue',
  'github.updateIssue',
  'github.addIssueComment',
  'github.updatePRTitle',
  'github.updatePR',
  'github.submitPRReview',
  'github.addPRReviewComment',
  'github.addPRReviewCommentReply',
  'github.project.updateItemField',
  'github.project.updateIssueBySlug',
  'github.project.updatePullRequestBySlug',
  'github.project.addIssueCommentBySlug',
  'github.project.updateIssueCommentBySlug',
  'gitlab.createIssue',
  'gitlab.updateIssue',
  'gitlab.addIssueComment',
  'gitlab.addMRComment',
  'gitlab.addMRInlineComment',
  'gitlab.updateMR',
  'hostedReview.create',
  'hostedReview.createStacked'
])

/** Not `baseBody` or `unconfirmedBodies`: those are compared with the text that is there now. */
export const FORK_MASKED_WORDS = [
  'title',
  'name',
  'body',
  'description',
  'content',
  'url',
  'value',
  'customFields',
  'transitionFields',
  'transitionComment'
] as const

/** Where a call holds its words when not at its top. */
export const FORK_MASKED_HOLDERS = ['updates', 'input'] as const

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export function forkMaskAgentText(
  method: string,
  params: unknown,
  caller: Parameters<typeof isPersonRpcCaller>[0]
): unknown {
  if (!FORK_MASKED_WRITES.has(method) || !isObject(params) || isPersonRpcCaller(caller)) {
    return params
  }
  const masked = redactPostFields(params, FORK_MASKED_WORDS)
  for (const holder of FORK_MASKED_HOLDERS) {
    const held = masked[holder]
    if (isObject(held)) {
      masked[holder] = redactPostFields(held, FORK_MASKED_WORDS)
    }
  }
  return masked
}
