// BAD-1306 (FORK.md "Bot rooms from the CLI"): a room Stop says, per member, whether a turn was
// running when it was stopped, so `orca bot room stop` never counts a member that had nothing to stop.
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

type CancelResult = Awaited<ReturnType<StructuredAgentSessionHost['mutations']['cancel']>>

export type BotRoomMemberStopResult = CancelResult & { botId: string; wasRunning: boolean }

/** Read on the room's queue, just before the member's cancel: the chat's own working state, the
 *  one its Stop button shows (a turn running, or a sent message its agent is taking up). */
async function memberTurnRunning(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<boolean> {
  return (await host.currentWork(sessionId))?.working() === true
}

export async function forkStopBotRoomMember(
  host: StructuredAgentSessionHost,
  member: { botId: string; sessionId: string },
  cancel: () => Promise<CancelResult>
): Promise<BotRoomMemberStopResult> {
  const wasRunning = await memberTurnRunning(host, member.sessionId)
  return { ...(await cancel()), botId: member.botId, wasRunning }
}

/** Stopped only when a turn was running and its chat's own Stop said it cancelled one. */
export function botRoomMemberStopped(result: BotRoomMemberStopResult): boolean {
  return result.wasRunning && result.ok && result.value.cancelled
}
