// BAD-1545 (FORK.md "Fleet view"): `orca fleet answer --message` replies through
// `orchestration.reply`, and its hard gate ran only in the CLI, so a caller that sent the reply
// itself skipped it. The host now reads every reply that says it relays the owner's words (the
// "Relayed from the owner by" line): the gate over the asked message and the answer, and for a
// hard gate the owner's message the line names, read here as `fork.botItems.relayAnswer` reads it.
import {
  hardGateRefusal,
  ownerHardGates,
  readRelayedAnswer
} from '../../../shared/fork/owner-relay'
import type { BotController } from '../../bots/core/bot-controller'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { sqliteTime } from '../fleet/owner-run-asks'
import { OwnerQuoteError, readOwnerQuote } from './owner-quote-check'

/** Throws when a relayed reply to a hard-gate ask names no owner's message this host can read. */
export async function forkRelayedReplyGate(
  bots: Pick<BotController, 'list'>,
  body: string,
  original: Pick<MessageRow, 'id' | 'subject' | 'body' | 'created_at'>
): Promise<void> {
  const relayed = readRelayedAnswer(body)
  if (!relayed) {
    return
  }
  const gates = ownerHardGates([original.subject, original.body, relayed.words])
  if (gates.length === 0) {
    return
  }
  if (!relayed.quote) {
    throw new OrchestrationError('invalid_argument', hardGateRefusal(gates))
  }
  try {
    await readOwnerQuote({
      bots,
      ref: relayed.quote,
      relayedBy: relayed.by,
      askedAt: sqliteTime(original.created_at),
      text: relayed.words,
      names: { ids: [original.id] },
      ask: { key: `message ${original.id}`, label: `message ${original.id}` }
    })
  } catch (error) {
    throw error instanceof OwnerQuoteError
      ? new OrchestrationError('invalid_argument', error.message)
      : error
  }
}
