// A paired server on another cloud than this computer (BAD-1944, FORK.md "A paired server's cloud").
// What this computer starts on a server (its sign-in, a bot's share link) goes to the server's own
// cloud provider. When that is not this computer's, the person is told plainly and offered a switch,
// instead of a sign-in that cannot help: this computer's own sign-in never signs a server in, and a
// server's sign-in page on another cloud is not opened here.
// The server says its provider in orcaAccount.status (`cloudProvider`). An older one does not; its
// provider is then learned from the sign-in link it sends, the first time this computer refuses it.
import { botHostTarget } from '@/lib/bot-hosts'
import { refreshBotHostOrcaAccount, useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { forkCloudProvider, type ForkCloudProvider } from '../../../../shared/fork/stably-cloud'
import {
  forgetLearnedHostCloud,
  forkOtherCloud,
  useLearnedHostCloud,
  type ForkHostOtherCloud
} from './fork-host-cloud-link'

/** The server's cloud when it is not this computer's; null when the same, or not known. */
export function useForkHostOtherCloud(hostId: ExecutionHostId): ForkHostOtherCloud | null {
  const account = useBotHostOrcaAccount(hostId)
  const learnedProvider = useLearnedHostCloud(hostId)
  const mine = useAppStoreKey('settings', (settings) => forkCloudProvider(settings))
  return forkOtherCloud(account?.cloudProvider ?? learnedProvider, mine)
}

type ForkSettingsUpdateReply = {
  applied: boolean
  rejected?: { key: string; reason: string }[]
}

/**
 * Sets the server's forkCloudProvider to `provider` (the person's click; an agent's write of it
 * waits for a person on the server), then reads its sign-in again. Throws with the server's reason.
 */
export async function switchForkHostCloud(
  hostId: ExecutionHostId,
  provider: ForkCloudProvider
): Promise<void> {
  const reply = await callRuntimeRpc<ForkSettingsUpdateReply>(
    botHostTarget(hostId),
    'fork.settings.update',
    { set: { forkCloudProvider: provider } }
  )
  const refused = reply.rejected?.[0]
  if (refused) {
    throw new Error(refused.reason)
  }
  forgetLearnedHostCloud(hostId)
  await refreshBotHostOrcaAccount(hostId, { fresh: true })
}
