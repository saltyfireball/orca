// Fork BAD-747: "Open in terminal" for an owner step. A terminal opens on the step's computer (this one,
// or a paired or SSH host Orca knows by name) in a workspace there, with the command typed in and NOT
// run: the owner presses Enter. A step naming no computer opens in the bot's own workspace. Run (BAD-925)
// opens the same terminal and presses Enter too; on a paired server the server opens it (BAD-1068, BAD-1069).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { buildSidebarHostOptions } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { translateHostDisplayLabel } from '@/runtime/hosts/display/execution-host-label'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runQuickCommandInNewTab } from '@/lib/terminal/quick-commands/run-quick-command-in-new-tab'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  botItemStepTyping,
  matchBotItemStepHost
} from '../../../../shared/bots/bot-item-step-terminal'
import { readForkBotOwnerStepsOpenInTerminal } from '../../../../shared/fork/bot-owner-steps'
import type { BotItemStep } from '../../../../shared/bots/bot-item-steps'

/** What a click did: the new terminal's tab id, or a plain sentence saying why nothing opened (BAD-944).
 *  `remote`: a paired server opened it (BAD-1068); its tab id is null when the server named none. */
export type BotStepLaunch =
  | { tabId: string; remote?: undefined }
  | { tabId: string | null; remote: true }
  | { error: string }

export type BotStepTerminal =
  /** `why`: what the button's tooltip says when it is off. */
  | {
      canOpen: false
      why: 'off' | 'none' | 'unsafe' | 'multiline' | 'unknown-host'
    }
  | {
      canOpen: true
      /** Types the command and stops; a paired server answers later (BAD-1069). */
      open: () => BotStepLaunch | Promise<BotStepLaunch>
      /** Types the command and presses Enter; a paired server answers later. */
      run?: () => BotStepLaunch | Promise<BotStepLaunch>
    }

const MAX_LABEL = 40

export function useBotStepTerminal(bot: Bot): (step: BotItemStep) => BotStepTerminal {
  const settings = useAppStoreKey('settings')
  const repos = useAppStoreKey('repos')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const enabled = readForkBotOwnerStepsOpenInTerminal(settings)
  const hosts = useMemo(
    () =>
      buildSidebarHostOptions({
        repos,
        sshTargetLabels,
        sshConnectionStates,
        settings,
        runtimeEnvironments,
        runtimeStatusByEnvironmentId,
        hostLabelOverrides: getHostDisplayLabelOverrides(settings)
      }).map((host) => ({
        id: host.id,
        label: translateHostDisplayLabel(host)
      })),
    [
      repos,
      sshTargetLabels,
      sshConnectionStates,
      settings,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId
    ]
  )
  // BAD-944: the Machine name setting is empty unless the owner typed one, so a step naming this Mac by its
  // own name ("studio") matched nothing and both buttons stayed off. Ask the local runtime what it is called.
  const [runtimeName, setRuntimeName] = useState('')
  useEffect(() => {
    let live = true
    callRuntimeRpc<RuntimeStatus>({ kind: 'local' }, 'status.get', undefined, { timeoutMs: 5_000 })
      .then((status) => {
        if (live && typeof status?.machineName === 'string') {
          setRuntimeName(status.machineName.trim())
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  const thisComputer = useMemo(
    () => [settings?.machineName?.trim() ?? '', runtimeName].filter(Boolean),
    [settings?.machineName, runtimeName]
  )
  const botWorkspace = bot.folderWorkspaceId ? folderWorkspaceKey(bot.folderWorkspaceId) : null

  /** A workspace on `hostId`, or the bot's own when no host is named. */
  const workspaceOn = useCallback(
    (hostId: ExecutionHostId | null): { worktreeId: string; hostId?: ExecutionHostId } | null => {
      if (hostId === null) {
        return botWorkspace ? { worktreeId: botWorkspace } : null
      }
      // BAD-944: a local worktree has no host id at all, so it is local when it names none. This computer's
      // steps run in the bot's own workspace (it lives here), else in any local worktree.
      if (hostId === LOCAL_EXECUTION_HOST_ID && botWorkspace) {
        return { worktreeId: botWorkspace }
      }
      const found = Object.values(worktreesByRepo)
        .flat()
        .find(
          (worktree) =>
            (getPaletteWorktreeExecutionHostId(worktree) ?? LOCAL_EXECUTION_HOST_ID) === hostId
        )
      if (!found) {
        return null
      }
      return hostId === LOCAL_EXECUTION_HOST_ID
        ? { worktreeId: found.id }
        : { worktreeId: found.id, hostId }
    },
    [botWorkspace, worktreesByRepo]
  )

  return useCallback(
    (step: BotItemStep): BotStepTerminal => {
      if (!enabled) {
        return { canOpen: false, why: 'off' }
      }
      const typing = botItemStepTyping(step.command)
      if (!typing.ok) {
        return { canOpen: false, why: typing.reason }
      }
      const hostId = step.host ? matchBotItemStepHost(step.host, hosts, thisComputer) : null
      const place = step.host && hostId === null ? null : workspaceOn(hostId)
      if (!place) {
        return { canOpen: false, why: 'unknown-host' }
      }
      const activate = (): BotStepLaunch | null => {
        // BAD-944: the tab is made in the step's workspace, which is often not the one on screen (an item
        // from another bot, or the Bots page itself). Bring that workspace forward first, or the terminal
        // opens out of sight and the click seems to do nothing.
        const outcome = activateAndRevealWorkspaceWithOutcome(place.worktreeId, {
          navigationIntent: 'user-open',
          // The terminal opened below is the surface: no extra empty one beside it.
          providesInitialSurface: true,
          ...(place.hostId ? { executionHostId: place.hostId } : {})
        })
        if ('refused' in outcome) {
          return {
            error:
              outcome.refused.reason === 'workspace-missing'
                ? 'The workspace for this step is gone, so no terminal opened. Copy the command instead.'
                : 'The workspace for this step cannot be opened right now, so no terminal opened. Copy the command instead.'
          }
        }
        return null
      }
      const launch = (pasteAndRun: boolean): BotStepLaunch | Promise<BotStepLaunch> => {
        const refused = activate()
        if (refused) {
          return refused
        }
        const opened = runQuickCommandInNewTab({
          command: {
            id: 'fork-bot-owner-step',
            label: step.title.slice(0, MAX_LABEL),
            action: 'terminal-command',
            command: typing.text,
            appendEnter: false
          },
          worktreeId: place.worktreeId,
          ...(place.hostId ? { executionHostId: place.hostId } : {}),
          ...(pasteAndRun ? { pasteAndRun: true } : { typeOnly: true }),
          quietHostFailure: true
        })
        if (typeof opened === 'boolean') {
          return {
            error: translate(
              'fork.botSteps.terminalNotOpened',
              'No terminal opened. Copy the command instead.'
            )
          }
        }
        // BAD-1068/BAD-1069: on a paired server the server makes the terminal and answers later.
        return 'host' in opened
          ? opened.host.then((hosted) =>
              'error' in hosted ? hosted : { tabId: hosted.tabId, remote: true as const }
            )
          : { tabId: opened.tabId }
      }
      return {
        canOpen: true,
        open: () => launch(false),
        run: () => launch(true)
      }
    },
    [enabled, hosts, thisComputer, workspaceOn]
  )
}
