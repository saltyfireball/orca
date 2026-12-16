// BAD-1856 (FORK.md "Approval cards show hidden characters"): a connector's approval prompt (Slack,
// Telegram, Feishu or Lark) draws hidden and direction characters as [U+XXXX] marks, opens with a
// warning when it holds any, and a cut says how much it left out. The answer sends the option id.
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

const cutLine = (characters: number): string =>
  `\u2026\n(${characters} more characters not shown. Open the chat in Orca to read all of it.)`

/** `text` cut to `maxBytes` of UTF-8, ending with how many characters the cut left out. */
export function forkClipUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf-8') <= maxBytes) {
    return text
  }
  const total = Array.from(text).length
  // The count only shrinks as more is kept, so the line sized for the whole text always fits.
  const noteBytes = Buffer.byteLength(cutLine(total), 'utf-8')
  const withNote = noteBytes * 2 <= maxBytes
  const budget = Math.max(0, maxBytes - (withNote ? noteBytes : Buffer.byteLength('\u2026')))
  let out = ''
  let bytes = 0
  let kept = 0
  for (const char of text) {
    const next = Buffer.byteLength(char, 'utf-8')
    if (bytes + next > budget) {
      break
    }
    bytes += next
    kept++
    out += char
  }
  const trimmed = out.trimEnd()
  return withNote ? `${trimmed}${cutLine(total - kept)}` : `${trimmed}\u2026`
}
