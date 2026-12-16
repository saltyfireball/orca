// BAD-1859 (FORK.md "A reused chat's automation prompt names its automation"): an automation that
// reuses an ordinary chat sent its prompt as a plain message, so the agent (and anyone reading the
// chat later) took it as the owner typing, mid-turn too since BAD-1826 lets it steer. Its message
// now carries the run's record, so the chat draws it as the automation's row by name, and one Orca
// line after the prompt names the automation and its maker for the agent. The prompt stays first and
// unchanged; a prompt that opens with a slash command gets no line, as the line would join its
// arguments (Claude joins a message's text blocks).
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionSendBody } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { automationRunLabel } from '../../../shared/fork/automation-maker'
import { captureAutomationRunMessage } from '../../automations/automation-run-message-capture'
import { automationVoiceOf } from './automation-maker-scope'

type RunAutomation = Parameters<typeof captureAutomationRunMessage>[0] & Pick<Automation, 'name'>
type Run = Parameters<typeof captureAutomationRunMessage>[1]

const SENT_BY: Record<AutomationRun['trigger'], string> = {
  scheduled: 'on its schedule',
  event: 'for an event it watches',
  manual: 'by Run now'
}

/** The Orca line after the prompt; null where it would change what the prompt does. */
export function forkReusedChatRunLine(automation: RunAutomation, run: Run): string | null {
  if (automation.prompt.startsWith('/')) {
    return null
  }
  const label = automationRunLabel({ name: automation.name, maker: automationVoiceOf(automation) })
  return `[Orca: ${label}. Orca sent it ${SENT_BY[run.trigger]}; it was not typed in this chat just now.]`
}

/** The reused chat's message: the prompt, Orca's line, and the run's record for its row. A record
 *  that cannot be read (a malformed name) sends the prompt as upstream did, never fails the run. */
export function forkReusedChatRunBody(
  automation: RunAutomation,
  run: Run
): AgentJournalMessageItem {
  try {
    const line = forkReusedChatRunLine(automation, run)
    return {
      ...structuredAgentSessionSendBody(
        line ? `${automation.prompt}\n\n${line}` : automation.prompt,
        []
      ),
      origin: 'automation-run',
      automationRun: captureAutomationRunMessage(automation, run, null)
    }
  } catch (error) {
    console.warn('[automations] the reused chat run was sent without its label:', error)
    return structuredAgentSessionSendBody(automation.prompt, [])
  }
}
