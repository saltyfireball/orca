// BAD-1859 (FORK.md "A reused chat's automation prompt names its automation"): a queued prompt of an
// automation that reuses an ordinary chat stays editable, as upstream's plain message was. The edit
// starts from the saved prompt, without Orca's line.
import type { AgentJournalMessageItem } from '../agent-session/journal/agent-session-journal-types'
import {
  automationRunInstructions,
  readAutomationRunMessage
} from '../automations/automation-run-message'

/** The saved prompt a reused chat's run carries; null for a bot's run and anything unreadable. */
export function forkReusedChatRunPrompt(body: AgentJournalMessageItem): string | null {
  const run =
    body.origin === 'automation-run' ? readAutomationRunMessage(body.automationRun) : undefined
  const [block, ...rest] = body.blocks
  if (!run || run.automation.bot || rest.length > 0 || block?.type !== 'text') {
    return null
  }
  const prompt = automationRunInstructions(block.text, run)
  const after = block.text.slice(prompt.length)
  // Text this build does not know after the prompt refuses the edit rather than dropping it.
  return after === '' || after.startsWith('\n\n[Orca: ') ? prompt : null
}
