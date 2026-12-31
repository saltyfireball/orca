// A message handed to an agent just before Orca stopped, which the agent never saved, goes back to
// the queue: sent again when that is proven, or shown as Not confirmed when it is not (BAD-2311).
import { USER_MESSAGE_SOURCE } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { DISPATCH_DOUBT_HOST_RESTARTED } from '../../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../native-chat/agent-session-journal/journal-sql-failure'
import { isOwnerObservationAtRest } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import { isForkPauseAllEngaged, onForkPauseAllChanged } from '../pause-all/pause-all-state'
import type { ForkCutMessage } from './cut-message-types'

/** An older cut is history: nobody expects it to run by itself. */
export const FORK_CUT_MESSAGE_MAX_AGE_MS = 24 * 60 * 60_000

const cutByRestart = (send: AgentJournalSubmission): boolean =>
  send.dispatchState === 'unknown' &&
  send.recovered === true &&
  send.reason === DISPATCH_DOUBT_HOST_RESTARTED

type Deps = Pick<StructuredAgentSessionHostDeps, 'agents' | 'logger'> & {
  store: Pick<StructuredAgentSessionHostDeps['store'], 'getConversation'>
}

/** Caller holds the chat's serialization. True once a message went back to the queue. */
export async function forkRecoverCutMessages(
  deps: Deps,
  sessionId: string,
  session: Pick<StructuredAgentSessionHostSession, 'journal' | 'child'> | undefined
): Promise<boolean> {
  const record = deps.store.getConversation(sessionId)
  const find = record && deps.agents?.registration(record.provider)?.adapter.forkFindCutMessages
  // A live or kept agent may still answer; its death brings this check back.
  if (
    !session ||
    session.child ||
    session.journal.locked ||
    !record ||
    !find ||
    !isOwnerObservationAtRest(record.ownerObservation) ||
    keptRunningProviderRelayPid(sessionId) !== null
  ) {
    return false
  }
  try {
    const { journal } = session
    const cut = await newestCutMessages(journal)
    if (cut.length === 0) {
      return false
    }
    const earlier = await journal.reads.input({ kind: 'latest-accepted-handover' })
    const ids = cut.map((send) => send.clientMessageId)
    const proof = await find({
      record,
      clientMessageIds: ids,
      startedBefore: earlier.sequence > 0
    }).catch((error: unknown) => {
      deps.logger.warn("reading a cut message in the agent's history failed", {
        scope: 'fork-cut-message',
        sessionId,
        error
      })
      return new Map<string, 'unsure'>()
    })
    if (!proof) {
      return false
    }
    const cuts = ids.flatMap((clientMessageId): ForkCutMessage[] => {
      const found = proof.get(clientMessageId) ?? 'unsure'
      return found === 'stored' || (found === 'missing' && isForkPauseAllEngaged())
        ? []
        : [{ clientMessageId, outcome: found === 'missing' ? 'resend' : 'unconfirmed' }]
    })
    if (cuts.length === 0) {
      return false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold-unsent returns the settled newest sequence or writer failure.
    const settled = (
      await journal.write({
        kind: 'hold-unsent',
        fence: record.currentFence,
        hold: { cause: 'hostRestarted' },
        cuts
      })
    ).value as JournalWriterSettled<number | null>
    if ('failure' in settled) {
      throw restoreJournalSqlFailure(settled.failure)
    }
    return settled.value !== null
  } catch (error) {
    deps.logger.warn('returning a cut message to the queue failed', {
      scope: 'fork-cut-message',
      sessionId,
      error
    })
    return false
  }
}

const sentAt = (send: AgentJournalSubmission): number =>
  send.acceptedSequence ?? send.submittedSequence ?? 0

/** Resume-all sends the cut messages Pause all held, once: each open chat is checked again. */
export function forkRecoverCutMessagesOnResume(
  sessions: ReadonlyMap<string, unknown>,
  recover: (sessionId: string) => Promise<void>
): () => void {
  return onForkPauseAllChanged((state) => {
    if (!state.engaged) {
      for (const sessionId of sessions.keys()) {
        void recover(sessionId)
      }
    }
  })
}

/** The person's own sends the stop cut, only while nothing newer was sent. */
async function newestCutMessages(
  journal: StructuredAgentSessionHostSession['journal']
): Promise<AgentJournalSubmission[]> {
  const { submissions } = await journal.reads.input({ kind: 'unsettled-submissions' })
  const cut = submissions.filter(
    (send) =>
      cutByRestart(send) &&
      // The writer reads a queued card's own sender, which its send does not name.
      (send.source
        ? send.source.kind === USER_MESSAGE_SOURCE.kind
        : send.origin === 'client' || send.queuedMessageId !== undefined) &&
      // The journal stamps sends with the wall clock.
      Date.now() - (send.handedOverAt ?? send.submittedAt) < FORK_CUT_MESSAGE_MAX_AGE_MS
  )
  if (cut.length === 0) {
    return cut
  }
  const sequence = Math.min(...cut.map((send) => sentAt(send)))
  const later = await journal.reads.input({ kind: 'accepted-inputs-after', sequence })
  const newest = Math.max(
    0,
    ...later.submissions
      .filter(
        (send) =>
          !cutByRestart(send) &&
          send.dispatchState !== 'rejected' &&
          !isQueuedAgentJournalSubmission(send)
      )
      .map((send) => sentAt(send))
  )
  return cut.filter((send) => sentAt(send) > newest)
}
