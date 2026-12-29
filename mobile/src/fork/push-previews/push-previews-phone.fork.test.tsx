// @vitest-environment happy-dom
// BAD-2032 on the phone: the Hide notification previews switch (off by default) goes to each host
// in the push registration filter, and a tap on a push sent with previews hidden still opens the
// chat that asked, read from the host's replay buffer once the computer is connected.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('react-native-svg', () =>
  Object.fromEntries(
    ['Svg', 'Circle', 'G', 'Line', 'Path', 'Polyline', 'Rect']
      .map((name) => [name, name])
      .concat([['default', 'Svg']])
  )
)
const storage = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value)
  }
}))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({
  useReducedMotionEnabled: () => true,
  useReduceMotion: () => true
}))
// The switch animates through reanimated; the row passes it its props as the real one gets them.
vi.mock('../../components/controls/MobileSwitch', () => ({
  MobileSwitch: (props: Record<string, unknown>) => createElement('Switch', props)
}))
// The settings page frame reaches native navigation; the section draws its rows in a plain view.
vi.mock('../../settings/settings-screen-frame', () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => createElement('View', null, children)
}))
type FakeHost = {
  sendRequest: ReturnType<typeof vi.fn>
  state: string
  asked: (string | undefined)[]
}
const host = vi.hoisted((): FakeHost => ({ sendRequest: vi.fn(), state: 'connected', asked: [] }))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: (hostId: string | undefined) => {
    host.asked.push(hostId)
    return {
      client: hostId ? { sendRequest: host.sendRequest } : null,
      clientId: null,
      state: hostId ? host.state : 'disconnected'
    }
  }
}))

import {
  DEFAULT_NOTIFICATION_DELIVERY,
  loadNotificationDeliveryPreferences,
  notificationPreferencesFilter,
  saveNotificationDeliveryPreferences
} from '../../notifications/delivery-policy/notification-delivery-preferences'
import { NotificationDeliverySection } from '../../notifications/delivery-policy/NotificationDeliverySection'
import { getNotificationNavigationTarget } from '../../notifications/navigation/notification-routing'
import type { NotificationNavigationTarget } from '../../notifications/navigation/notification-routing'
import { readOrcaPushPayload } from '../../notifications/payload-identity/push-payload'
import { ForkRedactedPushTapResolver } from './ForkRedactedPushTapResolver'
import { forkNoteRedactedPushTap, forkPendingRedactedPushTap } from './redacted-push-tap'

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
  storage.clear()
  host.sendRequest.mockReset()
  host.state = 'connected'
  host.asked.length = 0
  forkNoteRedactedPushTap(null, null)
})

function draw(element: ReturnType<typeof createElement>): ReactTestInstance {
  act(() => {
    tree = create(element)
  })
  return tree!.root
}

it('is off by default and sends the switch to the host only once it is on', async () => {
  const loaded = await loadNotificationDeliveryPreferences()
  expect(loaded.hidePreviews).toBe(false)
  expect(notificationPreferencesFilter(loaded)).not.toHaveProperty('hidePreviews')

  await saveNotificationDeliveryPreferences({ ...loaded, hidePreviews: true })
  const on = await loadNotificationDeliveryPreferences()
  expect(notificationPreferencesFilter(on)).toMatchObject({ hidePreviews: true })
})

it('shows the switch in the notification settings, off, and turns it on', () => {
  const changes: unknown[] = []
  const root = draw(
    createElement(NotificationDeliverySection, {
      value: DEFAULT_NOTIFICATION_DELIVERY,
      onChange: (value) => changes.push(value)
    })
  )
  const toggle = root.find(
    (node) => node.props.testID === 'notification-hidePreviews' && node.props.onValueChange
  )
  expect(toggle.props.value).toBe(false)
  expect(toggle.props.accessibilityLabel).toBe('Hide notification previews')
  act(() => toggle.props.onValueChange(true))
  expect(changes).toEqual([{ ...DEFAULT_NOTIFICATION_DELIVERY, hidePreviews: true }])
})

const RAW_ID = 'agent:repo-1%3A%3A%2Fhome%2Fsam%2Fpayments:pane-4:1767225600000'
const REDACTED_ID = `redacted:${bytesToHex(sha256(RAW_ID))}`

/** A tapped hidden-preview push as _layout reads it: the host only, then the kept tap. */
function tapHiddenPush(): NotificationNavigationTarget {
  const payload = readOrcaPushPayload({
    orca: {
      hostFingerprint: 'fp-1',
      notificationId: REDACTED_ID,
      notificationSeq: 7,
      notificationEpoch: 'ep-1',
      source: 'agent-task-complete'
    }
  })
  const target = getNotificationNavigationTarget({ hostId: 'host-1' })!
  expect(target.sessionTarget).toBeNull()
  forkNoteRedactedPushTap(target, payload)
  return target
}

function replay(rawId: string) {
  return {
    id: 'r1',
    ok: true,
    result: {
      epoch: 'ep-1',
      notifications: [
        {
          type: 'notification',
          notificationId: rawId,
          notificationSeq: 7,
          notificationEpoch: 'ep-1',
          worktreeId: 'repo-1::/home/sam/payments',
          paneKey: 'pane-4'
        }
      ]
    },
    _meta: { runtimeId: 'rt-1' }
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

it("opens the tapped push's chat once its computer answers", async () => {
  tapHiddenPush()
  host.sendRequest.mockResolvedValue(replay(RAW_ID))
  const opened: NotificationNavigationTarget[] = []
  draw(createElement(ForkRedactedPushTapResolver, { open: (target) => opened.push(target) }))
  await settle()
  expect(host.asked).toContain('host-1')
  expect(host.sendRequest).toHaveBeenCalledWith('notifications.getMissedSince', {
    lastSeenSeq: 6,
    epoch: 'ep-1',
    includeDesktopSuppressed: true
  })
  expect(opened).toHaveLength(1)
  expect(opened[0]).toMatchObject({
    hostId: 'host-1',
    sessionTarget: {
      name: '[hostId]/session/[worktreeId]',
      params: { hostId: 'host-1', worktreeId: 'repo-1::/home/sam/payments', paneKey: 'pane-4' }
    }
  })
  expect(forkPendingRedactedPushTap()).toBeNull()
})

it('waits for the connection, and stays on the computer when the host holds another notification', async () => {
  tapHiddenPush()
  host.state = 'connecting'
  host.sendRequest.mockResolvedValue(replay('agent:some-other-id'))
  const opened: NotificationNavigationTarget[] = []
  const element = createElement(ForkRedactedPushTapResolver, {
    open: (target) => opened.push(target)
  })
  draw(element)
  await settle()
  expect(host.sendRequest).not.toHaveBeenCalled()
  host.state = 'connected'
  act(() => tree!.update(createElement(ForkRedactedPushTapResolver, { open: element.props.open })))
  await settle()
  expect(host.sendRequest).toHaveBeenCalledTimes(1)
  expect(opened).toEqual([])
  expect(forkPendingRedactedPushTap()).toBeNull()
})

it('keeps no tap for a push that already names its chat', () => {
  forkNoteRedactedPushTap(
    getNotificationNavigationTarget({ hostId: 'host-1', worktreeId: 'w-1' }),
    readOrcaPushPayload({
      orca: {
        hostFingerprint: 'fp-1',
        notificationId: RAW_ID,
        notificationSeq: 7,
        notificationEpoch: 'e'
      }
    })
  )
  expect(forkPendingRedactedPushTap()).toBeNull()
})
