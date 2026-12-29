// BAD-1856 (FORK.md "Approval cards show hidden characters"): a connector's approval prompt (Slack,
// Telegram, Feishu or Lark) draws hidden and direction characters as [U+XXXX] marks and opens with a
// warning when it holds any. Upstream says when a prompt is cut. The answer sends the option id.
import {
  approvalHiddenWarning,
  approvalShownFields
} from '../../../shared/fork/approval-visible-text'

type SummaryFields = { description?: string; detail?: string | null }

/** The upstream summary of `body` with its text marked and its warning, within `limit`. */
export function forkConnectorApprovalSummary<T extends SummaryFields>(
  body: T,
  limit: number,
  format: (shown: T, limit: number) => string | undefined
): string | undefined {
  const { approval: shown, marked } = approvalShownFields(body)
  const warning = approvalHiddenWarning(marked)
  if (!warning) {
    return format(shown, limit)
  }
  const head = `${warning}\n\n`
  const summary = format(shown, Math.max(0, limit - Buffer.byteLength(head, 'utf-8')))
  return summary === undefined ? warning : `${head}${summary}`
}
