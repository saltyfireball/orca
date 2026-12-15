// Fork lines of `orca automations show`: the MCP profile its runs keep (BAD-800), and (BAD-1499)
// when an ended wait, read after its delete, ended and until when it is kept.
import type { Automation } from '../../shared/automations/automation-definition'
import { forkAutomationMcpProfileLines } from './automation-mcp-profile-line'
import { forkAutomationBusyChatLines } from '../../shared/fork/automation-busy-chat'

type EndedWait = { endedAt: number; keptUntil: number }

function endedWaitOf(result: unknown): EndedWait | null {
  if (typeof result !== 'object' || result === null || !('forkEndedWait' in result)) {
    return null
  }
  const ended = result.forkEndedWait
  return ended &&
    typeof ended === 'object' &&
    'endedAt' in ended &&
    typeof ended.endedAt === 'number' &&
    'keptUntil' in ended &&
    typeof ended.keptUntil === 'number'
    ? { endedAt: ended.endedAt, keptUntil: ended.keptUntil }
    : null
}

export function forkAutomationShowLines(result: {
  automation: Pick<Automation, 'forkMcpProfile' | 'creationKey' | 'forkBusyChat'>
}): string[] {
  const ended = endedWaitOf(result)
  return [
    ...forkAutomationMcpProfileLines(result.automation),
    // BAD-1826: what a run into its busy reused chat does.
    ...forkAutomationBusyChatLines(result.automation),
    ...(ended
      ? [
          `ended: ${new Date(ended.endedAt).toISOString()} (kept until ${new Date(ended.keptUntil).toISOString()}; it runs no more)`
        ]
      : [])
  ]
}
