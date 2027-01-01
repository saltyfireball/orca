// BAD-2342 (FORK.md): a server that is gone can be removed from the app, and its bots say how.
import { useAppStore } from '@/store'
import { useBotHostDown } from '@/lib/bot-host-views'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Translate } from '@/i18n/use-translate'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { isConnectedRuntimeHostState } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'

/** What every removal of a server says of its bots. */
export function forkServerBotsLeaveText(t: Translate): string {
  return t(
    'fork.goneServer.botsLeave',
    'Its bots and group chats leave the sidebar on this computer. Nothing on the host is deleted.'
  )
}

export function forkRemoveServerText(t: Translate): string {
  return t('fork.goneServer.removeServer', 'Remove server in Settings')
}

const selectAnswers = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))

type GoneServer = {
  name: string
  /** The saved server to remove; null when the computer it is reached through still answers. */
  environmentId: string | null
}

/** The paired server a bot or group can't be deleted on now; null when it answers, or is someone else's. */
export function useGoneServer(hostId: ExecutionHostId): GoneServer | null {
  const down = useBotHostDown(hostId)
  const shared = useSharedBotHostOf(hostId) !== null
  const name = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    selectExecutionHostDisplayLabel(state, hostId)
  )
  const host = parseExecutionHostId(hostId)
  const saved = host?.kind === 'runtime' ? pairingEnvironmentId(host.environmentId) : null
  const savedAnswers = useRuntimeHostStatusSelector(saved, selectAnswers)
  if (down === null || shared || saved === null || host?.kind !== 'runtime') {
    return null
  }
  const relayed = saved !== host.environmentId
  return { name, environmentId: relayed && savedAnswers ? null : saved }
}

/** Settings > Orca servers, at the row whose menu removes this server. */
export function openGoneServerRow(environmentId: string): void {
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'servers', repoId: null, sectionId: environmentId })
  state.openSettingsPage()
}
