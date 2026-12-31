// BAD-1856 (FORK.md "Approval cards show hidden characters"): a connector's approval prompt (Slack,
// Telegram, Feishu or Lark) draws hidden and direction characters as [U+XXXX] marks and opens with a
// warning when it holds any. BAD-2241: one that had to be cut ends with how much is missing. The
// answer sends the option id.
import {
  approvalHiddenWarning,
  approvalShownFields
} from '../../../shared/fork/approval-visible-text'
import type { AgentJournalApprovalItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isPlanApprovalSubject } from '#shared/agent-session/requests/prompts/agent-session-approval-subject'
import { forkSessionAllowsElsewhere, forkSessionAllowsText } from '#shared/fork/session-allows'
import { forkMissingNote, type ForkChatApproval } from '../approval-cut/chat-app-approval'

/** The upstream summary of `body` with its text marked, its warnings, and `limit` held.
 *  `toolCut`: how much of the tool's own name the app leaves out. `fence`: a rule as the app draws code. */
export function forkConnectorApprovalSummary(
  body: AgentJournalApprovalItem,
  limit: number,
  toolCut: number,
  fence: (text: string) => string,
  format: (shown: AgentJournalApprovalItem, limit: number) => ForkChatApproval
): ForkChatApproval {
  const { approval: shown, marked } = approvalShownFields(body)
  const warning = approvalHiddenWarning(marked)
  const head = warning ? `${warning}\n\n` : ''
  const within = (foot: string): ForkChatApproval => {
    const room = limit - Buffer.byteLength(`${head}${foot}`, 'utf-8')
    const { summary, missing } = format(shown, Math.max(0, room))
    return { summary: `${head}${summary ?? ''}`.trimEnd() || undefined, missing }
  }
  const besides = (body.forkCut ?? 0) + toolCut
  const whole = within('')
  // BAD-2322: the rules stand whole under the request, or the app does not offer to keep them.
  const allows = shown.forkSessionAllows
  if (allows?.length && whole.missing + besides === 0) {
    const notes = [
      { foot: `\n\n${forkSessionAllowsText(allows, fence)}` },
      { foot: `\n\n${forkSessionAllowsElsewhere(allows.length)}`, withoutSession: true as const }
    ]
    for (const { foot, ...rest } of notes) {
      const { summary, missing } = within(foot)
      if (missing === 0) {
        return { summary: `${summary ?? ''}${foot}`.trimStart(), missing, ...rest }
      }
    }
    return { ...whole, withoutSession: true }
  }
  // A plan is prose for Orca's own review; its cut line alone says that words are missing.
  if (whole.missing + besides === 0 || isPlanApprovalSubject(body.subject)) {
    return { ...whole, missing: 0 }
  }
  // The note takes room from the request, so its count is read with that room gone.
  const cut = within(`\n\n${forkMissingNote(Number.MAX_SAFE_INTEGER)}`)
  const missing = cut.missing + besides
  return { summary: `${cut.summary ?? ''}\n\n${forkMissingNote(missing)}`.trimStart(), missing }
}
