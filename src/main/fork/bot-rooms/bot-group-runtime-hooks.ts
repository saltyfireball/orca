// Fork hooks for bots/bot-group-runtime.ts, which sits at max-lines (v1.4.310 merge): its one
// namespace import (it also brings upstream's paused-bot mail rule), so each fork step rides an
// upstream line there. Pause all (BAD-818) and bot room hand-off holds (FORK.md).
import type { StructuredMailOwner } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotGroupRuntime } from '../../bots/bot-group-runtime'
import { forkBotRoomHopsChanged, installForkBotRoomHops } from '../bot-room-hops/bot-room-hop-inbox'
import {
  installForkPauseAllRoomHolds,
  releaseForkPauseAllRoomHolds
} from '../pause-all/pause-all-room-release'
import { installForkPauseAllBotMail } from '../pause-all/pause-all-bot-mail'

export { pausedBotChatHoldsMail } from '../../bots/bot-paused-mail'

/** A new group runtime, with the room hand-off holds and Pause all's room holds installed. */
export function installed(groups: BotGroupRuntime): BotGroupRuntime {
  installForkBotRoomHops(groups)
  installForkPauseAllRoomHolds(groups)
  return groups
}

/** BAD-818: resume-all delivers what Pause all held; installed with the first mail owner. */
export function withPauseAllBotMail(
  runtime: OrcaRuntimeService,
  owner: StructuredMailOwner
): StructuredMailOwner {
  installForkPauseAllBotMail(runtime)
  return owner
}

/** Upstream's resume of pending group turns (its failure is only warned of, as before), then the
 *  mail and hand-offs held by a Pause all switch released while the app was down go on. */
export async function resumePending(
  groups: BotGroupRuntime,
  runtime: OrcaRuntimeService,
  warn: (error: unknown) => void
): Promise<void> {
  try {
    groups.resumePending()
  } catch (error) {
    warn(error)
  }
  installForkPauseAllBotMail(runtime, true)
  await releaseForkPauseAllRoomHolds(groups)
}

/** Upstream's change notice, then the room hand-off holds a change settles. */
export function changed(groups: BotGroupRuntime, groupId?: string): void {
  groups.runtime.notifyBotGroupsChanged(groupId === undefined ? undefined : [groupId])
  forkBotRoomHopsChanged(groups, groupId)
}
