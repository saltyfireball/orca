// BAD-2032 (FORK.md "Hide notification previews"): a push sent with previews hidden carries no
// workspace or pane, only `redacted:<sha256(id)>` with its sequence and epoch. A tap on it first
// opens its computer, as before; this keeps the tap until that computer is connected, then reads
// the host's replay buffer (notifications.getMissedSince) for the one notification whose sequence,
// epoch and hashed id match, so the phone opens the chat that asked.
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import type { OrcaPushPayload } from '../../notifications/payload-identity/push-payload'
import type { NotificationNavigationTarget } from '../../notifications/navigation/notification-routing'

export type ForkRedactedPushTap = Readonly<{
  hostId: string
  notificationId: string
  notificationSeq: number
  notificationEpoch: string
  /** When the tap was kept; a tap older than FORK_REDACTED_TAP_TTL_MS is dropped. */
  at: number
}>

export const FORK_REDACTED_TAP_TTL_MS = 30_000
const REDACTED_ID = /^redacted:[0-9a-f]{64}$/

let pending: ForkRedactedPushTap | null = null
const listeners = new Set<() => void>()

function setPending(next: ForkRedactedPushTap | null): void {
  pending = next
  for (const listener of listeners) {
    listener()
  }
}

export function forkPendingRedactedPushTap(): ForkRedactedPushTap | null {
  return pending
}

export function subscribeForkRedactedPushTap(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps a tap on a hidden-preview push that routed only to its computer; any other tap clears it. */
export function forkNoteRedactedPushTap(
  target: NotificationNavigationTarget | null,
  payload: OrcaPushPayload | null,
  now: number = Date.now()
): void {
  const id = payload?.notificationId
  const seq = payload?.notificationSeq
  const epoch = payload?.notificationEpoch
  if (
    !target ||
    target.sessionTarget ||
    target.credentialRecovery ||
    !id ||
    !REDACTED_ID.test(id) ||
    seq === undefined ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    !epoch
  ) {
    setPending(null)
    return
  }
  setPending({
    hostId: target.hostId,
    notificationId: id,
    notificationSeq: seq,
    notificationEpoch: epoch,
    at: now
  })
}

/** Drops the kept tap if it is still this one. */
export function forkClearRedactedPushTap(tap: ForkRedactedPushTap): void {
  if (pending === tap) {
    setPending(null)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** The tapped notification's route fields from a getMissedSince reply, or null when the host no
 *  longer holds it (evicted, or a restart began a new epoch). */
export function forkRedactedPushRoute(
  reply: unknown,
  tap: ForkRedactedPushTap
): { hostId: string; worktreeId?: string; paneKey?: string; executionHost?: string } | null {
  const notifications = isRecord(reply) ? reply.notifications : null
  if (!Array.isArray(notifications)) {
    return null
  }
  for (const record of notifications) {
    if (!isRecord(record)) {
      continue
    }
    const rawId = readString(record.notificationId)
    if (
      record.type !== 'notification' ||
      record.notificationSeq !== tap.notificationSeq ||
      record.notificationEpoch !== tap.notificationEpoch ||
      !rawId ||
      `redacted:${bytesToHex(sha256(rawId))}` !== tap.notificationId
    ) {
      continue
    }
    const worktreeId = readString(record.worktreeId)
    const paneKey = readString(record.paneKey)
    const executionHost = readString(record.executionHost)
    return {
      hostId: tap.hostId,
      ...(worktreeId ? { worktreeId } : {}),
      ...(paneKey ? { paneKey } : {}),
      ...(executionHost ? { executionHost } : {})
    }
  }
  return null
}
