// BAD-2363 (FORK.md): a question for a phone that only wants alerts while the desktop is away waits here
// while the desktop is in use, and goes out once when the desktop goes away or the wait is over.
import { BoundedMap } from '#shared/collections/bounded-map'
import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import type { DeliveredNotificationIdentity } from '#shared/notifications/mobile-notification-identity'
import type { PushCoverageRequest } from '#shared/rpc-contract/notifications/notifications-params'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { pushAlertId, pushBurstHolder, pushBurstSubject } from '../../runtime/push/push-burst-slots'

export const HELD_ALERT_MS = 2 * 60_000
const AWAY_CHECK_MS = 5_000
const MAX_HELD = 64
const MAX_TOLD = 1_024

export type HeldAlert = {
  event: MobileNotificationDispatchEvent
  /** Burst holders: a phone that pairs again meanwhile keeps its place. */
  phones: ReadonlySet<string>
  until: number
}

/** `settled`: seen or answered while it waited. Another host that mirrors the chat must not send it either. */
type Told = 'at-once' | 'late' | 'settled'

export type HeldPhoneAlertsDeps = {
  /** Undefined: this host cannot say right now, and the alert waits on. */
  readDesktopAway: () => Promise<boolean | undefined>
  stillNeedsPerson: (event: MobileNotificationDispatchEvent) => boolean
}

/** What only a person can settle, and what an answer or a read takes down by its id. */
function isHeldKind({ source, agentState, notificationId }: MobileNotificationDispatchEvent) {
  return (
    !!notificationId &&
    (isAgentNeedsInputAlert(source, agentState) || notificationId.startsWith('bot-item-ask:'))
  )
}

/** One place per chat; a chat's own alerts name it only inside their attention key. */
function chatOf(event: MobileNotificationDispatchEvent): string {
  const { executionHost, attentionKey, paneKey, worktreeId } = event
  const chat = attentionKey?.startsWith('agent-attention:')
    ? attentionKey.split(':', 3).join(':')
    : (paneKey ?? attentionKey ?? worktreeId)
  return JSON.stringify([executionHost, chat])
}

const toldKey = (phone: string, event: MobileNotificationDispatchEvent): string =>
  JSON.stringify([
    phone,
    event.executionHost,
    pushBurstSubject(event),
    pushAlertId(event) ?? event.notificationId
  ])

export class HeldPhoneAlerts {
  private readonly held = new Map<string, HeldAlert>()
  private readonly told = new BoundedMap<string, Told>({ maxEntries: MAX_TOLD })
  private timer: { cancel: () => void } | undefined
  private checking = false

  constructor(
    private readonly deps: HeldPhoneAlertsDeps,
    private readonly send: (alert: HeldAlert, timeOver: boolean) => void
  ) {}

  /** `until` is set when a released alert comes back: the chat's own host still has a desktop in use. */
  hold(
    event: MobileNotificationDispatchEvent,
    phones: readonly string[],
    until = performance.now() + HELD_ALERT_MS
  ): void {
    // Without an id both hosts share, a mirrored question could reach the phone from each of them.
    if (!isHeldKind(event) || (event.executionHost && !pushAlertId(event))) {
      return
    }
    const waiting = phones.filter((phone) => !this.told.has(toldKey(phone, event)))
    if (waiting.length === 0) {
      return
    }
    const chat = chatOf(event)
    this.held.delete(chat)
    this.held.set(chat, { event, phones: new Set(waiting), until })
    if (this.held.size > MAX_HELD) {
      const [oldest] = this.held
      if (oldest) {
        this.release(...oldest, true)
      }
    }
    this.arm()
  }

  /** The agent of a terminal went on and finished, so what it asked before is over. */
  noteNews(event: MobileNotificationDispatchEvent): void {
    if (
      event.source === 'agent-task-complete' &&
      !event.attentionKey &&
      !isAgentNeedsInputAlert(event.source, event.agentState)
    ) {
      this.settle(chatOf(event))
    }
  }

  noteSent(phone: string, event: MobileNotificationDispatchEvent, late: boolean): void {
    if (isHeldKind(event)) {
      this.told.set(toldKey(phone, event), late ? 'late' : 'at-once')
      const alert = this.held.get(chatOf(event))
      if (alert?.phones.has(phone)) {
        const phones = new Set(alert.phones)
        phones.delete(phone)
        alert.phones = phones
      }
    }
  }

  wasSentLate(phone: string, event: MobileNotificationDispatchEvent): boolean {
    return isHeldKind(event) && this.told.get(toldKey(phone, event)) === 'late'
  }

  noteDismissed(target: Partial<DeliveredNotificationIdentity>): void {
    for (const [chat, { event }] of this.held) {
      if (
        event.notificationId === target.notificationId &&
        event.notificationEpoch === target.notificationEpoch &&
        (event.notificationSeq ?? 0) <= (target.notificationSeq ?? -1)
      ) {
        this.settle(chat)
      }
    }
  }

  /** The phones this host tells itself, or need not be told: a mirroring desktop leaves them out. */
  covered({ tokenDigests, subject, alertId }: PushCoverageRequest): string[] {
    if (!alertId) {
      return []
    }
    return tokenDigests.filter((digest) => {
      const phone = pushBurstHolder('', digest)
      const told = this.told.get(JSON.stringify([phone, undefined, subject, alertId]))
      return (
        told === 'late' ||
        told === 'settled' ||
        [...this.held.values()].some(
          ({ event, phones }) =>
            !event.executionHost &&
            phones.has(phone) &&
            pushBurstSubject(event) === subject &&
            pushAlertId(event) === alertId
        )
      )
    })
  }

  /** At a quit. The host that runs a mirrored chat holds its own alert, so only this host's go out. */
  close(): void {
    this.timer?.cancel()
    this.timer = undefined
    for (const [chat, alert] of this.held) {
      if (!alert.event.executionHost) {
        this.release(chat, alert, true)
      }
    }
    this.held.clear()
  }

  private settle(chat: string): void {
    const alert = this.held.get(chat)
    this.held.delete(chat)
    for (const phone of alert?.phones ?? []) {
      this.told.set(toldKey(phone, alert!.event), 'settled')
    }
  }

  private release(chat: string, alert: HeldAlert, timeOver: boolean): void {
    if (this.deps.stillNeedsPerson(alert.event)) {
      this.held.delete(chat)
      this.send(alert, timeOver)
    } else {
      this.settle(chat)
    }
  }

  private arm(): void {
    if (this.checking || this.timer || this.held.size === 0) {
      return
    }
    const next = Math.min(...[...this.held.values()].map(({ until }) => until))
    const delay = Math.min(AWAY_CHECK_MS, Math.max(0, next - performance.now()))
    this.timer = startUnrefTimeout(() => {
      this.timer = undefined
      void this.check()
    }, delay)
  }

  private async check(): Promise<void> {
    this.checking = true
    try {
      const away = await this.deps.readDesktopAway().catch(() => undefined)
      for (const [chat, alert] of this.held) {
        const timeOver = performance.now() >= alert.until
        // Answered or replaced during the read.
        if (this.held.get(chat) === alert && (timeOver || away === true)) {
          this.release(chat, alert, timeOver)
        }
      }
    } finally {
      this.checking = false
      this.arm()
    }
  }
}
