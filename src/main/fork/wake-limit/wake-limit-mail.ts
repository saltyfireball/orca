// BAD-2210: mail from another agent's chat is a wake that counts. At the limit it stays unread in the
// orchestration database, in order, while worker reports, item mail and Orca's own mail go on.
// A Dispatch's own mailbox (a worker's instructions) and a Run's (its reports) are never held.
// BAD-2269: a report type alone says nothing, as any chat can send it: only a worker's own is a report.
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../shared/agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readMessageSenderDispatch } from '../../runtime/orchestration/db/messages/message-sender-dispatch'
import type { MessageType } from '../../runtime/orchestration/db/orchestration-records'
import type { StructuredMailOwner } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { forkWakeLimits, forkWakeLimitsLoading } from './wake-limit'

const REPORTS = new Set<MessageType>([
  'worker_done',
  'escalation',
  'merge_ready',
  'heartbeat',
  'dispatch'
])

/** Mail another agent's chat wrote to this chat itself, and no report from a real Dispatch. */
function counts(
  db: OrchestrationDb | null,
  message: { id: string; from_handle: string },
  mailbox: string | undefined
): boolean {
  if (!parseOrcaSessionAddress(mailbox) || !parseOrcaSessionAddress(message.from_handle)) {
    return false
  }
  const type = db?.inbox.getMessageById(message.id)?.type
  return (
    type !== undefined &&
    !(db && REPORTS.has(type) && readMessageSenderDispatch(db, message.id) !== null)
  )
}

/** Unread mail held for this chat, for its inbox row. */
export function countForkWakeHeldMail(db: OrchestrationDb | null, sessionId: string): number {
  const mailbox = `orca_session_id:${sessionId}`
  return (
    db?.inbox
      .getUndeliveredUnreadMessages(mailbox)
      .filter((message) => counts(db, message, mailbox)).length ?? 0
  )
}

const unreadWhileLoading = new Set<string>()

/** Chats whose mail waited for the limit's file at start. */
export function takeForkWakeMailUnreadWhileLoading(): string[] {
  const chats = [...unreadWhileLoading]
  unreadWhileLoading.clear()
  return chats
}

/** The mail owner's rules with the wake limit over them. */
export function forkWakeLimitMailOwner(
  owner: StructuredMailOwner,
  getDb: () => OrchestrationDb | null
): StructuredMailOwner {
  // A resend keeps its operation id and is the same wake.
  const noted = new Set<string>()
  const noteCard = (from: AgentMessageSource | undefined, sessionId: string, id: string): void => {
    const notice = orchestrationMailNotice(from)
    const limits = forkWakeLimits()
    if (!limits || !notice || noted.has(id)) {
      return
    }
    const db = getDb()
    const mail = notice.messages.map((message) => ({
      id: message.messageId,
      from_handle: message.from
    }))
    if (mail.some((message) => counts(db, message, notice.mailbox))) {
      noted.add(id)
      if (noted.size > 500) {
        noted.delete([...noted][0]!)
      }
      limits.note(sessionId)
    }
  }
  return {
    mailHeld: owner.mailHeld,
    beforeSend: (input) => {
      owner.beforeSend(input)
      noteCard(input.body.from, input.sessionId, input.operationId)
    },
    narrowBatch: (sessionId, messages, mailbox) => {
      const narrowed = owner.narrowBatch(sessionId, messages, mailbox)
      const limits = forkWakeLimits()
      const loading = forkWakeLimitsLoading()
      if (!loading && !limits?.atLimit(sessionId)) {
        return narrowed
      }
      const db = getDb()
      const going = narrowed.messages.filter((message) => !counts(db, message, mailbox))
      if (going.length < narrowed.messages.length) {
        if (limits) {
          limits.hold(sessionId)
        } else {
          unreadWhileLoading.add(sessionId)
        }
      }
      return { ...narrowed, messages: going }
    }
  }
}
