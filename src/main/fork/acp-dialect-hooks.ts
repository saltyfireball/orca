// Fork fields of upstream's AcpDialect. acp-dialects/acp-dialect.ts sits at max-lines, so the
// fields, and one of that file's own imports, come through here in one import line.
import type { AcpHiddenCommands } from '../acp/acp-dialects/acp-context-report-dialect'

export type { AcpAgentError } from '../acp/transport/acp-errors'

export type ForkAcpDialectFields = AcpHiddenCommands & {
  /** BAD-836: why the listed models are fewer than the agent can offer, shown on the first row; null when not. */
  modelListNote?(modelIds: readonly string[]): string | null
  /** BAD-1470: attached files from the chat attachment store go as embedded resources too, when
   *  the agent advertises `embeddedContext`; its program may work on another computer. */
  embedsAttachments?: true
  /** BAD-2129: a prompt's answer carries the session's token totals since its process loaded it. */
  promptUsageTotals?: true
}
