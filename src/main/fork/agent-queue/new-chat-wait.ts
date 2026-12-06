// BAD-1523 (FORK.md "The memory launch hold delays a new chat"): what a sender that opens a new chat
// is told when the launch queue holds new chat starts now, and the queued start a listed automation
// run's chat waits on.
import {
  forkAgentQueueNewChatWaitLine,
  type ForkAgentQueueEntry,
  type ForkAgentQueueNewLaunchHold
} from '../../../shared/fork/agent-queue'
import { forkAgentQueueSnapshot } from './agent-queue-service'
import { shouldHoldLaunches } from './launch-hold'

/** What holds a new chat's start now (the queue is on and a hold such as low memory is in force);
 *  null when a new chat starts as soon as the queue has room. */
export function forkAgentQueueNewLaunchHold(): ForkAgentQueueNewLaunchHold | null {
  const hold = shouldHoldLaunches()
  if (!hold.hold || !forkAgentQueueSnapshot().enabled) {
    return null
  }
  return {
    reason: hold.reason ?? 'held',
    ...(hold.maxWaitMs !== undefined ? { maxWaitMs: hold.maxWaitMs } : {})
  }
}

/** `line` with the wait a new chat's start faces now, for a sender that opens one. */
export function withForkNewChatWait(line: string, chat: string): string {
  const hold = forkAgentQueueNewLaunchHold()
  return hold ? `${line} ${forkAgentQueueNewChatWaitLine(hold, chat)}` : line
}

/** The queued start of this chat, if it waits in the queue now. */
export function forkAgentQueueEntryOf(sessionId: string): ForkAgentQueueEntry | null {
  return forkAgentQueueSnapshot().entries.find((entry) => entry.sessionId === sessionId) ?? null
}
