// BAD-2344 (FORK.md): the phone says why Delete is off for a bot or group, and where its server is removed.
import { forkDeleteOffText } from '#shared/fork/delete-off'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'

type Reach = { name: string; state: ConnectionState }

/** `server`: the one `computer` relays to, which only that computer can remove. Null while both answer. */
export function forkDeleteOffLine(
  t: Translate,
  { computer, server }: { computer: Reach; server: Reach | null }
): string | null {
  if (computer.state !== 'connected') {
    const where = t(
      'fork.deleteOff.editComputer',
      'Edit computer can remove it from this phone, unless it is on your Orca account.'
    )
    return `${forkDeleteOffText(t, computer.name)} ${where}`
  }
  if (!server || server.state === 'connected') {
    return null
  }
  const where = t(
    'fork.deleteOff.onComputer',
    'Remove it on {{computer}}, in Settings > Remote Orca servers.',
    { computer: computer.name }
  )
  return `${forkDeleteOffText(t, server.name)} ${where}`
}

/** That line on a bot's or group's own route; `hostName` is the computer or server it runs on. */
export function useForkDeleteOffLine(hostId: string, hostName: string): string | null {
  const t = useMobileTranslation()
  const { pairedHostState, state, workspaceServer } = useWorkspaceClient(hostId)
  const computerName = useHostDisplay(useHostProfile(hostId)).title
  return forkDeleteOffLine(t, {
    computer: {
      name: (workspaceServer && computerName) || hostName,
      state: pairedHostState
    },
    server: workspaceServer ? { name: hostName, state } : null
  })
}
