// Fork hook for structured-agent-session-idle-sweep.ts, which sits at max-lines (v1.4.310 merge):
// the chat stall's verdict on a chat the sweep found held busy (FORK.md "Chat stall").
import type { StructuredAgentSessionIdleSweepDeps } from '../../native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep'
import type { StructuredAgentSessionHostSession } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'

/** The stall's verdict from the chat's journal progress and its owner process; undefined with no stall. */
export async function forkStallVerdict(
  deps: Pick<StructuredAgentSessionIdleSweepDeps, 'stall' | 'store'>,
  sessionId: string,
  session: Pick<StructuredAgentSessionHostSession, 'journal'>
): Promise<'hold' | 'release' | undefined> {
  const cursor = session.journal.cursor()
  const ownerPid =
    deps.store.getConversation(sessionId)?.ownerObservation?.ownerProcess?.pid ?? null
  return deps.stall?.(sessionId, { progress: `${cursor.epoch}:${cursor.sequence}`, ownerPid })
}
