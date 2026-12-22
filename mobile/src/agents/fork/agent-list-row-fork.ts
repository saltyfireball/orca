// Fork hooks for MobileAgentListRows.tsx, which sits at max-lines (v1.4.318 merge): the row's lead
// (BAD-1471) and its error boundary (BAD-1993) come through one import line, with the conversation
// fork names that file already imported from upstream.
import { forkWorkCardKey } from '../../../../src/shared/fork/work-place'
import type { AgentListRow } from '../agent-list-rows'

export { withForkRowErrorBoundary } from '../../components/fork/ForkRowErrorBoundary'
// Upstream's own, re-exported so the rows file keeps one import line for the fork.
export { MobileForkMarkedName } from '../../session/fork/MobileForkMarkedName'
export { mobileForkAccessibleName } from '../../session/fork/mobile-fork-marked-name'

/** Whose work it is and the card it is about, ahead of the row's place: a worker names the bot that
 *  started it, as a bot's own chat already does by its workspace's name. */
export function forkAgentRowLead(
  row: AgentListRow,
  agent: { conversationName?: string | null; taskTitle?: string | null }
): (string | null)[] {
  const startedBy = row.bot && row.bot.id !== row.entry.bot?.id ? row.bot.name : null
  const cardKey = forkWorkCardKey({
    branch: row.entry.branch,
    workspaceName: row.entry.workspaceName,
    conversationName: agent.conversationName,
    task: agent.taskTitle
  })
  return [startedBy, cardKey]
}
