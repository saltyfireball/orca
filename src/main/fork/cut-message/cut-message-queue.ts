// The journal writer's part of BAD-2311: which cut messages may come back, and as what card.
import type Database from '../../sqlite/sync-database'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  journalDomainQueueRow,
  replaceJournalDomainQueueRow
} from '../../native-chat/agent-session-journal/journal-domain-queue-rows'
import { queuedByPersonInOrca } from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { readJournalDomainUserStopInForce } from '../../native-chat/agent-session-journal/queued-messages/journal-domain-queue-reads'
import {
  readJournalDomainSubmissionAttempt,
  readJournalDomainSubmissionBody,
  type JournalDomainSubmissionCommit,
  type JournalDomainSubmissionTarget
} from '../../native-chat/agent-session-journal/submissions/journal-domain-submission-records'
import type { ForkCutMessage } from './cut-message-types'

export const FORK_CUT_UNCONFIRMED = agentSessionFailureWords(
  agentSessionFailureFact('unconfirmed'),
  { surface: 'rejection' }
)

/** Read again in the transaction: a message settled or stopped meanwhile stays as it is. */
export function forkCutMessageSends(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  cuts: readonly ForkCutMessage[]
) {
  const stop = readJournalDomainUserStopInForce(db, target)
  return cuts.flatMap(({ clientMessageId, outcome }) => {
    const attempt = readJournalDomainSubmissionAttempt(db, target, clientMessageId)
    const sentAt = attempt?.handover?.sequence ?? attempt?.sequence ?? 0
    if (
      !attempt ||
      attempt.submission.dispatchState !== 'unknown' ||
      attempt.submission.recovered !== true ||
      (stop !== null && stop.sequence > attempt.sequence)
    ) {
      return []
    }
    const body =
      attempt.admission.body ?? readJournalDomainSubmissionBody(db, target, clientMessageId)
    // Mail, automation runs and connector messages have their own ways back.
    if (
      body?.kind !== 'message' ||
      body.command ||
      !attempt.admittedPersonal ||
      !queuedByPersonInOrca({ body })
    ) {
      return []
    }
    const sure = !isSlashText(body) && !agentWroteAfter(db, target, sentAt)
    return [
      {
        submission: attempt.submission,
        attemptSequence: attempt.sequence,
        cut: sure ? outcome : ('unconfirmed' as const)
      }
    ]
  })
}

/** The agent may run one of these without saving it under the message's own id. */
const isSlashText = (body: AgentJournalMessageItem): boolean => {
  const first = body.blocks.find((block) => block.type === 'text')
  return first?.type === 'text' && first.text.trimStart().startsWith('/')
}

/** Output after the handover may answer it, whatever the agent's history says. */
function agentWroteAfter(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  sequence: number
): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND sequence>?
        AND hidden=0 AND (kind NOT IN ('message','turn','status')
          OR (kind='message' AND message_role='assistant')) LIMIT 1`)
      .get(target.sessionId, target.epoch, sequence) !== undefined
  )
}

/** Cards the send came from: free of the reopened queue's pause, or waiting for a person's Send. */
export function forkRequeueCutCards(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  cut: ForkCutMessage['outcome'] | undefined,
  commit: Pick<JournalDomainSubmissionCommit, 'cards' | 'cursor'>
): void {
  if (!cut) {
    return
  }
  commit.cards = commit.cards.map((card) => {
    const prior = journalDomainQueueRow(db, target, card.messageId)
    if (!prior) {
      return card
    }
    const requeued = {
      ...prior.card,
      ...(cut === 'resend'
        ? { state: 'waiting' as const, returnedReason: null, returnedRejection: null }
        : {
            state: 'returned' as const,
            returnedReason: FORK_CUT_UNCONFIRMED.reason,
            returnedRejection: FORK_CUT_UNCONFIRMED.rejection
          }),
      holdReason: null,
      consumedAs: null,
      queuedAt: commit.cursor
    }
    replaceJournalDomainQueueRow(db, target, prior, requeued)
    return requeued
  })
}
