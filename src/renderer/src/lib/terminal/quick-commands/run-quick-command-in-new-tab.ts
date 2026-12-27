import { useAppStore } from '@/store/index'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  flattenTerminalQuickCommand,
  flattenTerminalQuickCommandForReportedShell,
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { quickCommandHostTarget } from './quick-command-host-platform'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  hostTerminalEnvironmentId,
  openHostTerminalCommand,
  type HostTerminalLaunch
} from '@/fork/host-terminal-command/host-terminal-command'

export type RunQuickCommandInNewTabArgs = {
  command: TerminalQuickCommand
  worktreeId: string
  historyId?: string
  /** Tab group the user clicked from. Keeps the spawned terminal in the
   *  pane the user initiated from when available. */
  groupId?: string | null
  /** Pins the terminal tab to this host instead of the copy selected at launch. */
  executionHostId?: ExecutionHostId
  /** Fork BAD-747: paste the command as written and stop, with no Enter and no one-line flattening. */
  typeOnly?: boolean
  /** Fork BAD-925: with typeOnly off, paste the command as written (no flattening) and press Enter. */
  pasteAndRun?: boolean
  /** Fork BAD-1069: the caller shows a paired server's refusal itself (no toast). */
  quietHostFailure?: boolean
}

/** A tab made here, or (fork BAD-1069) a paired server's answer for a terminal it makes. */
export type RunQuickCommandInNewTabResult =
  | { tabId: string }
  | { host: Promise<HostTerminalLaunch> }

function resolveQuickCommandGroupId(
  worktreeId: string,
  tabId: string,
  fallbackGroupId: string | null | undefined
): string | null {
  const state = useAppStore.getState()
  return (
    state.unifiedTabsByWorktree[worktreeId]?.find(
      (tab) => tab.entityId === tabId && tab.contentType === 'terminal'
    )?.groupId ??
    fallbackGroupId ??
    state.activeGroupIdByWorktree[worktreeId] ??
    null
  )
}

function resolveQuickCommandLaunchGroupId(
  worktreeId: string,
  requestedGroupId: string | null | undefined
): string | null {
  return requestedGroupId ?? useAppStore.getState().activeGroupIdByWorktree[worktreeId] ?? null
}

/** Queue terminal commands until shell readiness and always append Enter (run differs from right-click Insert). Agent prompts use their launch path; OpenCode2 submits after TUI readiness because --prompt can remain unsent. */
export function runQuickCommandInNewTab({
  command,
  worktreeId,
  groupId,
  executionHostId,
  typeOnly = false,
  pasteAndRun = false,
  quietHostFailure = false,
  historyId = command.id
}: RunQuickCommandInNewTabArgs): RunQuickCommandInNewTabResult | null {
  const targetGroupId = groupId ?? undefined
  if (isTerminalAgentQuickCommand(command)) {
    if (!command.prompt.trim() || !supportsTerminalAgentQuickCommand(command.agent)) {
      return null
    }
    const result = launchAgentInNewTabWithOutcome({
      requestId: createNonSecureContextUuid(),
      agent: command.agent,
      prompt: command.prompt,
      worktreeId,
      groupId: targetGroupId,
      ...(command.agent === 'opencode' || command.agent === 'opencode2'
        ? { promptDelivery: 'submit-after-ready' as const }
        : {}),
      launchSource: 'quick_command',
      quickCommandLabel: command.label
    })
    if (!result || 'refused' in result) {
      return null
    }
    if (result?.surface.kind === 'local-terminal') {
      const launchedGroupId = resolveQuickCommandGroupId(worktreeId, result.surface.tabId, groupId)
      if (launchedGroupId) {
        useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
      }
      return { tabId: result.surface.tabId }
    }
    if (result?.surface.kind === 'host-published') {
      const launchedGroupId = resolveQuickCommandLaunchGroupId(worktreeId, groupId)
      if (launchedGroupId) {
        useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
      }
    }
    if (result) {
      return null
    }
    return null
  }

  // Reject whitespace-only input before spawning an unexplained empty terminal.
  if (!command.command.trim()) {
    return null
  }
  // Fork BAD-1069: a server workspace's tabs are the server's; a tab made here is dropped with its paste.
  const environmentId = hostTerminalEnvironmentId(worktreeId, executionHostId)
  if (environmentId) {
    const launchedGroupId = resolveQuickCommandLaunchGroupId(worktreeId, groupId)
    if (launchedGroupId) {
      useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
    }
    return {
      host: openHostTerminalCommand({
        environmentId,
        worktreeId,
        command:
          typeOnly || pasteAndRun ? command.command : flattenTerminalQuickCommand(command).command,
        ...(targetGroupId ? { groupId: targetGroupId } : {}),
        ...(typeOnly ? { typeOnly: true } : {}),
        ...(quietHostFailure ? { quiet: true } : {})
      })
    }
  }
  const store = useAppStore.getState()
  const hostTarget = quickCommandHostTarget(worktreeId)
  const flattenCommand = hostTarget.isReportedDefaultShell
    ? flattenTerminalQuickCommandForReportedShell
    : flattenTerminalQuickCommand
  const tab = store.createTab(worktreeId, targetGroupId, undefined, {
    quickCommandLabel: command.label,
    pendingStartup: typeOnly
      ? { command: command.command, delivery: 'terminal-paste', typeOnly: true }
      : pasteAndRun
        ? { command: command.command, delivery: 'terminal-paste' }
        : {
            // The new tab always runs the command, so comment lines must stay out of it.
            command: flattenCommand(
              { ...command, appendEnter: true },
              hostTarget.hostPlatform,
              hostTarget.shellFamily
            ).command
          },
    ...(executionHostId ? { executionHostId } : {})
  })

  // Switch to terminal view like the + button; otherwise an editor keeps the new tab invisible.
  store.setActiveTabType('terminal', worktreeId)

  // Persist appended order or reconciliation’s terminals-first fallback moves the new tab to index zero.
  persistAgentLaunchTabOrder(worktreeId, tab.id)

  const launchedGroupId = resolveQuickCommandGroupId(worktreeId, tab.id, groupId)
  if (launchedGroupId) {
    useAppStore.getState().setRecentQuickCommandForGroup(launchedGroupId, historyId)
  }

  return { tabId: tab.id }
}
