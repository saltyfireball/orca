// Fork hooks for structured-agent-session-idle-sweep.ts, which sits at max-lines (v1.4.310 merge,
// again at v1.4.318): its fork deps join upstream's by intersection, and the sweep reaches the
// chat stall (FORK.md "Chat stall"), chat sleep's keep-awake and Sleepers' forced sweep (FORK.md
// "Sleepers") through three calls folded into upstream lines. The forced sweep itself is
// ForkStructuredAgentSessionIdleSweep (sleepers/fork-idle-sweep.ts), built where upstream builds it.
import type { StructuredAgentSessionIdleSweepDeps } from '../../native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep'
import type { StructuredAgentSessionHostSession } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import { forkScheduleHoldsIdle } from '../chat-schedules/schedule-holds'
import type { ForkPendingSchedule } from '../chat-schedules/pending-schedule'
import type { ForkSleepersSweep } from '../sleepers/sleepers-sweep-registry'

export type ForkIdleSweepDeps = {
  /** Fork chat sleep: true keeps an idle chat awake this tick (a chat on screen). */
  keepAwake?: (sessionId: string) => boolean
  /** Fork chat stall: judges a chat held busy (null input: not held); release retires it. */
  stall?: (
    sessionId: string,
    input: { progress: string; ownerPid: number | null } | null
  ) => Promise<'hold' | 'release'>
  attachStall?: (tick: () => Promise<void>) => void
  /** Fork sleepers: handed the sweep once so "sleep now" can run it on one chat. */
  attach?: (sweep: ForkSleepersSweep) => void
  /** Fork (BAD-2314): the schedules the chat's agent would lose if it stopped. */
  pendingSchedules?: (sessionId: string, now: number) => ForkPendingSchedule[]
}

// Upstream's own, re-exported so the sweep keeps one import line for the fork.
export { isQueuedAgentJournalSubmission, forkScheduleHoldsIdle }

type Deps = StructuredAgentSessionIdleSweepDeps
type Session = StructuredAgentSessionHostSession

/** Sessions a Sleepers "sleep now" is sweeping, per sweep. */
const forcedBySweep = new WeakMap<object, Set<string>>()

/** Runs `sweep` as a forced sweep of one chat: no idle window and no keep-awake. */
export async function forkForcedSweep(
  sweep: object,
  sessionId: string,
  run: () => Promise<void>
): Promise<void> {
  const forced = forcedBySweep.get(sweep) ?? new Set<string>()
  forcedBySweep.set(sweep, forced)
  forced.add(sessionId)
  try {
    await run()
  } finally {
    forced.delete(sessionId)
  }
}

/** A forced sweep's window after the provider confirms idle: none. */
export function forkForcedWindow(sweep: object, sessionId: string): 0 | undefined {
  return forcedBySweep.get(sweep)?.has(sessionId) ? 0 : undefined
}

/** The stall's verdict from the chat's journal progress and its owner process; undefined with no stall. */
export async function forkStallVerdict(
  deps: Pick<Deps, 'stall' | 'store'>,
  sessionId: string,
  session: Pick<Session, 'journal'>
): Promise<'hold' | 'release' | undefined> {
  const cursor = session.journal.cursor()
  const ownerPid =
    deps.store.getConversation(sessionId)?.ownerObservation?.ownerProcess?.pid ?? null
  return deps.stall?.(sessionId, { progress: `${cursor.epoch}:${cursor.sequence}`, ownerPid })
}

/** A chat the sweep found held busy: the stall releases one with no progress, else it is touched
 *  as upstream does. */
export async function forkHeldBusy(deps: Deps, sessionId: string, session: Session): Promise<void> {
  if ((await forkStallVerdict(deps, sessionId, session)) === 'release') {
    await deps.stopAgent(sessionId, 'fork-chat-stall')
    await deps.closeConversation(sessionId)
    return
  }
  deps.sessions.touch(sessionId)
}

/** True when this tick leaves the chat as it is: a forced sweep never cuts a provider mid-start or
 *  a send waiting on one, and an unforced one keeps a chat chat sleep holds awake. */
export async function forkSweepSkip(
  sweep: object,
  deps: Deps,
  sessionId: string,
  session: Session
): Promise<boolean> {
  await deps.stall?.(sessionId, null)
  if (forkForcedWindow(sweep, sessionId) === 0) {
    return (
      session.child?.phase === 'starting' || (await queuedOrDelivering(deps, sessionId, session))
    )
  }
  if (deps.keepAwake?.(sessionId)) {
    deps.sessions.touch(sessionId)
    return true
  }
  return false
}

async function queuedOrDelivering(deps: Deps, sessionId: string, session: Session) {
  return (
    deps.deliveryActive(sessionId) ||
    (await session.journal.reads.input({ kind: 'recoverable-submissions' })).submissions.some(
      isQueuedAgentJournalSubmission
    )
  )
}
