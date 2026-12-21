// BAD-2032: a phone's Hide notification previews switch reaches the host in its push registration
// and that phone alone gets the redacted payload; another phone on the same host is unaffected.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  parseMobilePushRegistration,
  type MobilePushRegistration
} from '../../../shared/notifications/mobile-push-contract'
import { NotificationRegisterPushParams } from '../../../shared/rpc-contract/notifications/notifications-params'
import { PushDispatcher } from '../../runtime/push/push-dispatcher'
import type {
  PushGatewayClient,
  PushSendNotification
} from '../../runtime/push/push-gateway-client'
import {
  redactedMobilePushNotificationId,
  type MobilePushDeliveryMode
} from '../../runtime/push/mobile-push-delivery-policy'
import { storeDevicePushRegistration } from '../../runtime/push/linked-push-anchor'

const NOW = Date.UTC(2026, 0, 1)
const NOTIFICATION_ID = 'agent:repo-1%3A%3A%2Fhome%2Fsam%2Fpayments:pane-4:1767225600000'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

/** A phone's registration as the host stores it from the phone's own registerPush params. */
function registered(deviceId: string, hidePreviews: boolean): MobilePushRegistration {
  const params = NotificationRegisterPushParams.parse({
    platform: 'android',
    token: `token-${deviceId}-0123456789abcdef0123456789abcdef`,
    filter: { onlyWhenDesktopAway: false, ...(hidePreviews ? { hidePreviews: true } : {}) }
  })
  let stored: MobilePushRegistration | undefined
  storeDevicePushRegistration(
    {
      setPushRegistration: (_id, registration) => {
        stored = registration ?? undefined
        return true
      }
    },
    { ...params, deviceId },
    `reg-${deviceId}`
  )
  // As a host restart reads it back from the device registry.
  return parseMobilePushRegistration(JSON.parse(JSON.stringify(stored)))!
}

function sendsTo(mode?: MobilePushDeliveryMode) {
  const sent = new Map<string, PushSendNotification[]>()
  const client: Pick<PushGatewayClient, 'send'> = {
    send: async ({ registrationIds, notification }) => {
      for (const id of registrationIds) {
        sent.set(id, [...(sent.get(id) ?? []), notification])
      }
      return {
        ok: true,
        results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
      }
    }
  }
  const devices = [
    { deviceId: 'phone-private', pushRegistration: registered('phone-private', true) },
    { deviceId: 'phone-plain', pushRegistration: registered('phone-plain', false) }
  ]
  const dispatcher = new PushDispatcher({
    client,
    registry: { listDevices: () => devices, setPushRegistration: () => true },
    ...(mode ? { deliveryMode: mode } : {})
  })
  dispatcher.start()
  const identity = { notificationId: NOTIFICATION_ID, notificationSeq: 3, notificationEpoch: 'ep' }
  dispatcher.enqueue({
    type: 'notification',
    source: 'agent-task-complete',
    agentState: 'waiting',
    title: 'payments / fix-refunds',
    body: 'Run rm -rf build/ in /home/sam/payments?',
    worktreeId: 'repo-1::/home/sam/payments',
    paneKey: 'pane-4',
    emittedAt: NOW,
    desktopAway: true,
    ...identity
  })
  dispatcher.enqueue({ type: 'dismiss', ...identity })
  return sent
}

it('keeps the switch through the register params and a registry reload, and only when on', () => {
  expect(registered('a', true).filter.hidePreviews).toBe(true)
  expect(registered('b', false).filter).not.toHaveProperty('hidePreviews')
})

it('sends the hiding phone only generic text and an opaque id, and the other phone the full push', () => {
  const sent = sendsTo()
  const [alert, dismiss] = sent.get('reg-phone-private')!
  expect(alert).toMatchObject({
    title: 'Orca',
    body: 'An agent needs your attention. Open Orca to view.',
    notificationId: redactedMobilePushNotificationId(NOTIFICATION_ID),
    notificationSeq: 3,
    notificationEpoch: 'ep'
  })
  expect(alert).not.toHaveProperty('worktreeId')
  expect(alert).not.toHaveProperty('paneKey')
  expect(JSON.stringify(alert)).not.toContain('payments')
  // Its dismissal names the same opaque id, so it still clears that alert.
  expect(dismiss).toMatchObject({
    kind: 'dismiss',
    notificationId: redactedMobilePushNotificationId(NOTIFICATION_ID)
  })

  const [plainAlert, plainDismiss] = sent.get('reg-phone-plain')!
  expect(plainAlert).toMatchObject({
    title: 'payments / fix-refunds',
    body: 'Run rm -rf build/ in /home/sam/payments?',
    notificationId: NOTIFICATION_ID,
    worktreeId: 'repo-1::/home/sam/payments',
    paneKey: 'pane-4'
  })
  expect(plainDismiss).toMatchObject({ notificationId: NOTIFICATION_ID })
})

it('leaves the host-wide redacted mode as it was for every phone', () => {
  const sent = sendsTo('redacted')
  for (const id of ['reg-phone-private', 'reg-phone-plain']) {
    const [alert] = sent.get(id)!
    expect(alert).toMatchObject({
      title: 'Orca',
      notificationId: redactedMobilePushNotificationId(NOTIFICATION_ID)
    })
    expect(alert).not.toHaveProperty('worktreeId')
  }
})
