// Fork: the reply write, shared by orchestration.reply and a custom ACP agent's final
// answer; kept out of reply-method.ts, which sits at its line budget.
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import { replySubject } from '../../../../../../shared/orchestration/mailbox/reply-subject'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { botAnswerPayload, type groupAnswerTurn } from './bot-request-outcome'

/** Stores a reply to plain mail, with a bot request's answer record in the same write, and shows
 *  it in the room that answered it. `refuse` runs inside the write, before the mail is stored, and
 *  `stored` inside it after. */
export function storeMailReply(
  runtime: OrcaRuntimeService,
  original: MessageRow,
  recipient: { to: string; runId: string | undefined; redirectedDispatchId?: string },
  replyFrom: string,
  body: string,
  answerTurn: Awaited<ReturnType<typeof groupAnswerTurn>>,
  bindGroupMail: (messageId: string) => void,
  refuse?: () => void,
  stored?: () => void
): MessageRow {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const senderDispatchId = db.dispatchLookup.getActiveDispatchForIdentity(
    replyFrom,
    runtime.parts.records.getTerminalPaneKey(replyFrom) ?? undefined
  )?.id
  // The answer's record and its mail commit together, so a crash between them can't keep one alone.
  const reply = runLifecycleWriteTransaction(db.db, 'reply_with_answer', () => {
    refuse?.()
    // Refuses a group room's second answer, before the original is marked read.
    const payload = botAnswerPayload(db, original, answerTurn !== null, recipient)
    const mail = db.messages.insertMessage({
      from: replyFrom,
      senderDispatchId,
      to: recipient.to,
      redirectedDispatchId: recipient.redirectedDispatchId,
      subject: replySubject(original.subject),
      body,
      threadId: original.thread_id ?? original.id,
      replyTo: original.id,
      runId: recipient.runId,
      payload,
      aboutRequest: payload && original.id
    })
    bindGroupMail(mail.id)
    stored?.()
    db.inbox.markAsRead([original.id], { kind: 'reply' })
    return mail
  })
  // Written only now, so a reply refused above (the room's second answer) never shows in it.
  if (answerTurn) {
    runtimeBotGroups(runtime).saveAnswer(answerTurn, body)
  }
  return reply
}
