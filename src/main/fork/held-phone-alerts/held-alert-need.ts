// BAD-2363 (FORK.md): what a held phone alert asks its host before it goes out late.
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { agentAttentionTurnAt } from '#shared/agent-status/presentation/agent-turn-unread'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import { isNotificationSourceEnabled } from '#shared/notifications/notification-source-gate'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { activityMarkRegistryForStore } from '../../runtime/client/activity-marks/activity-mark-registry'
import type { HeldPhoneAlertsDeps } from './held-phone-alerts'

function stillNeedsPerson(
  { parts }: Pick<OrcaRuntimeService, 'parts'>,
  event: MobileNotificationDispatchEvent
): boolean {
  const { source, agentState, worktreeId, paneKey, executionHost, emittedAt } = event
  const store = parts.host.store
  // Turned off or muted since it was held.
  const settings = store?.getSettings().notifications
  if (
    (settings && !isNotificationSourceEnabled(settings, source, agentState)) ||
    (worktreeId && parts.catalog.isWorkspaceNotificationMuted(worktreeId))
  ) {
    return false
  }
  const row = paneKey && !executionHost ? parts.agents.agentTransitions.latestRow(paneKey) : null
  if (!paneKey || !row) {
    return true
  }
  const isChat = chatPaneKeySessionId(paneKey) !== null
  // A chat takes its own question down; a terminal's answer shows only in its agent's state.
  if (!isChat && !isAgentNeedsInputAlert(source, row.state)) {
    return false
  }
  const readAt = activityMarkRegistryForStore(store)?.marks().acknowledgedAgentsByPaneKey[paneKey]
  // A chat can ask in the middle of a turn that was read before the question.
  const askedAt = isChat ? (emittedAt ?? 0) : agentAttentionTurnAt(row)
  return readAt === undefined || readAt < askedAt
}

export function heldAlertDeps(runtime: Pick<OrcaRuntimeService, 'parts'>): HeldPhoneAlertsDeps {
  return {
    readDesktopAway: () => runtime.parts.events.mobileNotifications.forkDesktopAway(),
    stillNeedsPerson: (event) => {
      try {
        return stillNeedsPerson(runtime, event)
      } catch (error) {
        // A host that cannot say must not lose the question.
        console.warn('[push] Could not check whether a held alert is still needed:', error)
        return true
      }
    }
  }
}
