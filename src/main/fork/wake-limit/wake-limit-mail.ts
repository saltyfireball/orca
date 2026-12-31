// BAD-2210: mail from another agent's chat is a wake that counts. At the limit it stays unread in the
// orchestration database, in order, while worker reports, item mail and Orca's own mail go on.
// A Run's mailbox (its workers' reports) is never held. BAD-2326: a worker's is, for mail from an agent
// that neither coordinates it nor reports to it, so two workers cannot wake each other all night.
// BAD-2269: a report type alone says nothing, as any chat can send it: only a worker's own is a report.
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../shared/agent-session/journal/agent-session-message-source'
import {
  formatOrcaSessionAddress,
  parseOrcaSessionAddress
} from '../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readMessageSenderDispatch } from '../../runtime/orchestration/db/messages/message-sender-dispatch'
import type {
  DispatchContextRow,
  MessageType
} from '../../runtime/orchestration/db/orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from '../../runtime/orchestration/db/runs/run-coordinator-orca-session'
import type { StructuredMailOwner } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { resolveStructuredWorkerIdentity } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { dispatchReportMailbox } from '../../runtime/orchestration/workers/reports/dispatch-report-mailbox'
import { liveDispatchesOf } from './wake-limit-dispatches'
import { forkWakeLimits, forkWakeLimitsLoading } from './wake-limit'

const REPORTS = new Set<MessageType>([
  'worker_done',
  'escalation',
  'merge_ready',
  'heartbeat',
  'dispatch'
])

const DISPATCH = 'dispatch:'
type Mail = { id: string; from_handle: string }

/** The Dispatch the sender works on: as Orca recorded it with the mail, or its live one. */
function senderDispatch(db: OrchestrationDb, { id, from_handle }: Mail) {
  const recorded = readMessageSenderDispatch(db, id)?.dispatchId
  return recorded
    ? db.dispatches.getDispatchContextById(recorded)
    : db.dispatchLookup.findActiveDispatchForAssignee(from_handle)
}

/** Whether this sender gave the worker its Task or coordinates its Run now. */
function coordinates(db: OrchestrationDb, from: string, worker: DispatchContextRow): boolean {
  const run = db.runs.getRun(worker.run_id)
  if (from === worker.creator_handle || from === run?.coordinator_handle) {
    return true
  }
  const chat = parseOrcaSessionAddress(from)
  const root = chat && canonicalOrcaSessionId(chat)
  return (
    root !== null &&
    [worker.creator_orca_session_id, run && currentRunCoordinatorOrcaSessionId(run)].some(
      (id) => id && canonicalOrcaSessionId(id) === root
    )
  )
}

/** Mail to a worker from an agent that is neither its coordinator nor a helper reporting to it. */
function countsForWorker(db: OrchestrationDb, message: Mail, mailbox: string): boolean {
  const worker = db.dispatches.getDispatchContextById(mailbox.slice(DISPATCH.length))
  if (!worker || coordinates(db, message.from_handle, worker)) {
    return false
  }
  const sender = senderDispatch(db, message)
  if (!sender) {
    // Orca's own mail, a person's shell and another computer name no agent of this one.
    return (
      parseOrcaSessionAddress(message.from_handle) !== null ||
      resolveStructuredWorkerIdentity(message.from_handle, db) !== null
    )
  }
  return (
    sender.id !== worker.id &&
    sender.id !== worker.creator_dispatch_id &&
    dispatchReportMailbox(db, sender) !== mailbox
  )
}

/** Mail another agent wrote to this chat or to the worker it is, and no report from a real Dispatch. */
function counts(db: OrchestrationDb | null, message: Mail, mailbox: string | undefined): boolean {
  if (mailbox?.startsWith(DISPATCH)) {
    return db !== null && countsForWorker(db, message, mailbox)
  }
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
  const chat = parseOrcaSessionAddress(`orca_session_id:${sessionId}`)
  if (!db || !chat) {
    return 0
  }
  return [
    formatOrcaSessionAddress(chat),
    ...liveDispatchesOf(db, sessionId).map(({ id }) => `${DISPATCH}${id}`)
  ].reduce(
    (held, mailbox) =>
      held +
      db.inbox.getUndeliveredUnreadMessages(mailbox).filter((mail) => counts(db, mail, mailbox))
        .length,
    0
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
          if (mailbox?.startsWith(DISPATCH)) {
            limits.tellCoordinator(sessionId, mailbox.slice(DISPATCH.length))
          }
        } else {
          unreadWhileLoading.add(sessionId)
        }
      }
      return { ...narrowed, messages: going }
    }
  }
}
