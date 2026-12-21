// BAD-2032: opens the chat behind a tapped hidden-preview push once its computer is connected (see
// redacted-push-tap.ts). Mounted once under the RPC client provider; it draws nothing.
import { useEffect, useSyncExternalStore } from 'react'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { pushMissedSinceRead } from '../../notifications/dismissal/push-dismissal-operations'
import { getNotificationNavigationTarget } from '../../notifications/navigation/notification-routing'
import type { NotificationNavigationTarget } from '../../notifications/navigation/notification-routing'
import {
  FORK_REDACTED_TAP_TTL_MS,
  forkClearRedactedPushTap,
  forkPendingRedactedPushTap,
  forkRedactedPushRoute,
  subscribeForkRedactedPushTap
} from './redacted-push-tap'

export function ForkRedactedPushTapResolver({
  open
}: {
  open: (target: NotificationNavigationTarget) => void
}) {
  const tap = useSyncExternalStore(
    subscribeForkRedactedPushTap,
    forkPendingRedactedPushTap,
    forkPendingRedactedPushTap
  )
  const { client, state } = useHostClient(tap?.hostId)
  useEffect(() => {
    if (!tap) {
      return
    }
    const left = tap.at + FORK_REDACTED_TAP_TTL_MS - Date.now()
    if (left <= 0) {
      forkClearRedactedPushTap(tap)
      return
    }
    const timer = setTimeout(() => forkClearRedactedPushTap(tap), left)
    return () => clearTimeout(timer)
  }, [tap])
  useEffect(() => {
    if (!tap || !client || state !== 'connected') {
      return
    }
    let live = true
    void pushMissedSinceRead
      .request(client, {
        lastSeenSeq: tap.notificationSeq - 1,
        epoch: tap.notificationEpoch,
        includeDesktopSuppressed: true
      })
      .then((reply) => {
        const read = pushMissedSinceRead.interpret(reply)
        if (!live || forkPendingRedactedPushTap() !== tap) {
          return
        }
        forkClearRedactedPushTap(tap)
        const route = read.accepted ? forkRedactedPushRoute(read.value, tap) : null
        const target = route ? getNotificationNavigationTarget(route) : null
        if (target?.sessionTarget) {
          open(target)
        }
      })
      .catch(() => {
        // The computer stays open, as a tap on such a push did before.
        forkClearRedactedPushTap(tap)
      })
    return () => {
      live = false
    }
  }, [tap, client, state, open])
  return null
}
