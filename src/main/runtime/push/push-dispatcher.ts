// Send background push after socket fan-out without making sockets wait or fail on gateway results.
import {
  allowsMobilePushDelivery,
  mobilePushAlertContent
} from '#shared/notifications/mobile-push-alert'
import type { MobileNotificationEvent } from '#shared/notifications/mobile-notification-events'
import type { DeliveredNotificationIdentity } from '#shared/notifications/mobile-notification-identity'
import { isAgentSessionQuestionAttentionKey } from '#shared/agent-session/view/agent-session-attention'
import {
  PushBurstSlots,
  pushBurstHolder,
  mirrorCoverage,
  type MirrorCoverage,
  type ExecutionHostPushCoverage
} from './push-burst-slots'
import type { PushSendResult, PushGatewayClient, PushSendNotification } from './push-gateway-client'
import { PushOutcomeCounters } from './push-outcome-counters'
import type {
  PushCoverageRequest,
  PushCoverageResult
} from '#shared/rpc-contract/notifications/notifications-params'
import {
  buildMobilePushNotificationPayload,
  redactedMobilePushNotificationId,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'

import {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry,
  type PushTarget
} from './push-target-registry'
import { redactPostFields } from '#shared/connectors/connector-post-redaction'
import { forkBrandText } from '../../../shared/fork/brand/fork-brand'
import {
  FORK_PUSH_PAYLOAD_MODES,
  forkTargetPushDeliveryMode
} from '../../fork/push-previews/push-target-delivery-mode'
import {
  HeldPhoneAlerts,
  type HeldAlert,
  type HeldPhoneAlertsDeps
} from '../../fork/held-phone-alerts/held-phone-alerts'

export {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry
} from './push-target-registry'

const PUSH_RETRY_DELAY_MS = 2_000
// Split requests at the gateway's per-send limit so extra paired phones still receive notifications.
export const MAX_REGISTRATIONS_PER_SEND = 20

type PushDispatcherOptions = {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  deliveryMode?: MobilePushDeliveryMode
  /** Test seam: lets a suite drive the single retry without real time. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  coverage?: ExecutionHostPushCoverage
  /** Fork (BAD-2363): without it, a question asked while the desktop is in use is dropped. */
  held?: HeldPhoneAlertsDeps
}

type LateAlert = HeldAlert & { timeOver: boolean }

export type { PushCoverageRequest }

const NOTHING_QUEUED: ReadonlyMap<string, PushSendResult> = new Map()
type PushReceipts = 'request' | ReadonlyMap<string, string>

export class PushDispatcher {
  private readonly slots = new PushBurstSlots()
  private readonly outcomes = new PushOutcomeCounters()
  private stopped = false
  private readonly pendingMirrors = new Set<MobileNotificationEvent>()
  private readonly client: Pick<PushGatewayClient, 'send'>
  private readonly registry: PushDispatcherRegistry
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly scheduleRetry: (run: () => void, delayMs: number) => void
  private readonly coverage: ExecutionHostPushCoverage | undefined
  private readonly held: HeldPhoneAlerts | undefined
  private readonly lateSends = new Set<Promise<unknown>>()

  constructor(options: PushDispatcherOptions) {
    this.held =
      options.held &&
      new HeldPhoneAlerts(options.held, (alert, timeOver) =>
        this.sendAfterCoverage(alert.event, { ...alert, timeOver })
      )
    this.coverage = options.coverage
    this.client = options.client
    this.registry = options.registry
    this.deliveryMode = options.deliveryMode ?? 'full'
    this.scheduleRetry =
      options.scheduleRetry ??
      ((run, delayMs) => {
        // Why: a pending push retry must never hold the app open at quit.
        setTimeout(run, delayMs).unref?.()
      })
  }

  start(): void {
    this.stopped = false
  }

  /** Resolves once the gateway has answered for the held alerts a quit sends. */
  stop(): Promise<unknown> {
    if (!this.stopped) {
      this.held?.close()
    }
    this.stopped = true
    this.pendingMirrors.clear()
    this.outcomes.flush()
    return Promise.allSettled(this.lateSends)
  }

  enqueue(event: MobileNotificationEvent): void {
    if (this.stopped || this.deliveryMode === 'disabled') {
      return
    }
    if (event.type === 'dismiss') {
      this.cancelPendingMirrors(event.dismissedDelivery ?? event)
      this.held?.noteDismissed(event.dismissedDelivery ?? event)
    } else {
      this.held?.noteNews(event)
    }
    this.sendAfterCoverage(event)
  }

  private sendAfterCoverage(event: MobileNotificationEvent, late?: LateAlert): void {
    const answer =
      event.type === 'notification' && this.coverage
        ? mirrorCoverage(
            this.registry,
            late ? { ...event, desktopAway: undefined } : event,
            this.coverage
          )
        : undefined
    if (!answer) {
      this.send(event, undefined, late)
      return
    }
    this.pendingMirrors.add(event)
    void answer.then((covered) => {
      if (this.pendingMirrors.delete(event) && !this.stopped) {
        this.send(event, covered, late)
      }
    })
  }

  // Why: a dismiss must not be followed by the alert it retires while that alert awaits coverage.
  private cancelPendingMirrors(target: Partial<DeliveredNotificationIdentity>): void {
    const { notificationId, notificationEpoch, notificationSeq } = target
    if (!notificationId || !notificationEpoch || notificationSeq === undefined) {
      return
    }
    for (const pending of this.pendingMirrors) {
      if (
        pending.notificationId === notificationId &&
        pending.notificationEpoch === notificationEpoch &&
        pending.notificationSeq !== undefined &&
        pending.notificationSeq <= notificationSeq
      ) {
        this.pendingMirrors.delete(pending)
      }
    }
  }

  async coveredTokenDigests(request: PushCoverageRequest): Promise<PushCoverageResult> {
    if (this.stopped || this.deliveryMode === 'disabled') {
      return { coveredTokenDigests: [] }
    }
    const result = await this.slots.coveredDigests(this.registry, request)
    const held = this.held?.covered(request) ?? []
    return held.length
      ? {
          ...result,
          coveredTokenDigests: [...new Set([...result.coveredTokenDigests, ...held])]
        }
      : result
  }

  private send(event: MobileNotificationEvent, covered?: MirrorCoverage, late?: LateAlert): void {
    try {
      const alert =
        event.type === 'notification' && event.emittedAt !== undefined && !event.executionHost
          ? this.slots.beginAlert(event)
          : undefined
      const plan = this.planSend(event, covered, late)
      if (!plan) {
        return
      }
      // Fork (BAD-2032): a phone that hides previews gets the redacted payload in its own send.
      for (const [sound, mode] of [true, false].flatMap((sound) =>
        FORK_PUSH_PAYLOAD_MODES.map((mode) => [sound, mode] as const)
      )) {
        const targets = plan.targets.filter(
          (target) =>
            (target.registration.filter.sound !== false) === sound &&
            forkTargetPushDeliveryMode(this.deliveryMode, target.registration.filter) === mode
        )
        for (let start = 0; start < targets.length; start += MAX_REGISTRATIONS_PER_SEND) {
          const batch = targets.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
          const queued = this.deliver(
            batch,
            { ...plan.notificationFor(mode), ...(!sound ? { sound: false } : {}) },
            0,
            alert ? 'request' : covered?.receipts
          )
          if (late) {
            this.lateSends.add(queued)
            void queued.finally(() => this.lateSends.delete(queued))
          }
          for (const { slots, registration } of batch) {
            const { registrationId, tokenDigest } = registration
            if (slots && tokenDigest) {
              const receipt = queued.then((results) => {
                const result = results.get(registrationId)
                return (
                  result && { digest: tokenDigest, registrationId, receiptId: result.receiptId }
                )
              })
              this.slots.recordDelivery(slots, registrationId, receipt, alert)
            }
          }
        }
      }
    } catch (error) {
      console.warn('[push] Failed to prepare a push notification:', error)
    }
  }

  private planSend(
    event: MobileNotificationEvent,
    covered?: MirrorCoverage,
    late?: LateAlert
  ): {
    targets: PushTarget[]
    notificationFor: (mode: MobilePushDeliveryMode) => PushSendNotification
  } | null {
    if (event.type === 'dismiss') {
      const target = event.dismissedDelivery ?? event
      const { notificationId, notificationSeq, notificationEpoch } = target
      if (notificationSeq === undefined || !notificationEpoch) {
        return null
      }
      return {
        targets: livePushTargets(this.registry.listDevices(), Date.now()),
        notificationFor: (mode) => ({
          kind: 'dismiss',
          expiresAt: Date.now() + 300_000,
          notificationId:
            mode === 'redacted' || isAgentSessionQuestionAttentionKey(notificationId)
              ? redactedMobilePushNotificationId(notificationId)
              : notificationId,
          notificationSeq,
          notificationEpoch,
          source: 'agent-task-complete',
          agentState: null,
          title: forkBrandText('Orca'),
          body: '',
          sound: false
        })
      }
    }
    // Fork (BAD-2257): keys come out before the text is cut to a push's length.
    const content = mobilePushAlertContent(redactPostFields(event, ['title', 'body']))
    if (!content) {
      return null
    }
    // A desktop active on the execution host counts, even while this mirror sits idle.
    const alert =
      covered?.desktopAway === false && !late?.timeOver
        ? { ...event, desktopAway: false }
        : late
          ? { ...event, desktopAway: undefined }
          : event
    // Fork (BAD-2363): kept from a phone only because the desktop is in use.
    const waiting: string[] = []
    const targets = livePushTargets(this.registry.listDevices(), Date.now()).flatMap((target) => {
      const { deviceId, registration } = target
      const holder = pushBurstHolder(deviceId, registration.tokenDigest)
      if (
        (late && !late.phones.has(holder)) ||
        this.held?.wasSentLate(holder, event) ||
        (registration.tokenDigest !== undefined && covered?.digests.has(registration.tokenDigest))
      ) {
        return []
      }
      if (!allowsMobilePushDelivery(registration.filter, alert)) {
        if (
          allowsMobilePushDelivery(registration.filter, { ...alert, desktopAway: undefined }) &&
          // A mirrored chat's own host can only name a phone by its digest.
          (!event.executionHost || registration.tokenDigest !== undefined)
        ) {
          waiting.push(holder)
        }
        return []
      }
      if (event.emittedAt === undefined) {
        return [target]
      }
      const slots = this.slots.reserve(holder, event, late ? Date.now() : event.emittedAt)
      if (!slots) {
        return []
      }
      this.held?.noteSent(holder, event, late !== undefined)
      return [{ ...target, slots }]
    })
    if (waiting.length > 0) {
      this.held?.hold(event, waiting, late?.until)
    }
    if (targets.length === 0) {
      return null
    }
    return {
      targets,
      // Question previews cannot be recalled while gateway delivery is disabled.
      notificationFor: (mode) =>
        buildMobilePushNotificationPayload(
          isAgentSessionQuestionAttentionKey(event.notificationId) ? 'redacted' : mode,
          event,
          content
        )
    }
  }

  private async deliver(
    targets: readonly PushTarget[],
    notification: PushSendNotification,
    attempt: number,
    receipts?: PushReceipts
  ): Promise<ReadonlyMap<string, PushSendResult>> {
    if (this.stopped) {
      return NOTHING_QUEUED
    }
    const currentTargets = targets.filter((target) =>
      this.registry
        .listDevices()
        .some(
          (device) =>
            device.deviceId === target.deviceId &&
            device.pushRegistration === target.registration &&
            target.registration.expiresAt > Date.now()
        )
    )
    if (!currentTargets.length) {
      return NOTHING_QUEUED
    }
    try {
      const result = await this.client.send({
        registrationIds: currentTargets.map((target) => target.registration.registrationId),
        notification,
        receipts:
          receipts === 'request'
            ? receipts
            : receipts?.size
              ? currentTargets.map(
                  ({ registration }) =>
                    registration.tokenDigest && receipts.get(registration.tokenDigest)
                )
              : undefined
      })
      if (this.stopped) {
        return NOTHING_QUEUED
      }
      if (result.ok) {
        const queued = new Map<string, PushSendResult>()
        for (const entry of result.results) {
          if (entry.status === 'queued') {
            queued.set(entry.registrationId, entry)
          }
          if (entry.status === 'error' || entry.status === 'rate_limited') {
            this.outcomes.record(entry.status)
          }
        }
        dropDeadPushRegistrations(this.registry, targets, result.results)
        return queued
      }
      this.outcomes.record(result.reason)
      // Retry transport misses once; an identical refused payload will be refused again.
      if (attempt === 0 && result.reason === 'unreachable') {
        // Inside this delivery, so a mirroring host's coverage ask waits for the retry's outcome.
        return await new Promise((resolve) => {
          this.scheduleRetry(
            () => resolve(this.deliver(targets, notification, attempt + 1, receipts)),
            PUSH_RETRY_DELAY_MS
          )
        })
      }
    } catch (error) {
      console.warn('[push] Push send failed:', error)
    }
    return NOTHING_QUEUED
  }
}
