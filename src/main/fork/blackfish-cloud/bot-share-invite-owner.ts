// BAD-2049 (FORK.md "Only the owner manages invites"): bots.teamShares.add and remove, and bots.delete
// (BAD-2073), make the bot's Blackfish Cloud sign-in invites follow its share list, which admits a person or signs one out
// everywhere. BAD-1999 keeps fork.cloudInvites to this computer's own window and a person's orca CLI
// here; the share methods also take a paired window or phone. So the invite sync runs only for the
// callers fork.cloudInvites accepts; any other caller's share is saved and its invite is left for
// the owner, with a line saying so.
import { FORK_CLOUD_INVITES_OWNER_ONLY } from '../../../shared/fork/blackfish-login-invites'
import type { RpcContext } from '../../runtime/rpc/core'
import { forkPairingAgentCaller } from '../pairing-person/pairing-person-gate'
import { forkSignInService } from './blackfish-login-config'
import { forkSyncBotShareLoginInvites } from './login-invites'

/** This computer's own window or its local orca CLI, never a teammate: who may touch Cloud invites. */
export function forkLocalOwnerCaller(ctx: Pick<RpcContext, 'caller' | 'callerScope'>): boolean {
  const local = ctx.caller?.kind === 'desktop' || ctx.caller?.kind === 'local-cli'
  return local && ctx.callerScope?.kind !== 'bot-share'
}

const LEFT_FOR_OWNER = {
  add: 'Shared. No Blackfish Cloud sign-in invite was sent: the owner invites them.',
  remove:
    'Removed from the share list. Their Blackfish Cloud sign-in invite was not revoked: the owner revokes it.',
  delete:
    'Bot deleted. The Blackfish Cloud sign-in invites of the people it was shared with were not revoked: the owner revokes them.'
} as const

/**
 * After a share list change or the bot's delete: the owner's own call syncs the bot's sign-in invites; anyone else's
 * changes no invite. Returns the line for a caller whose invite was left alone, else undefined.
 */
export async function forkSyncBotShareInvitesAsOwner(
  ctx: RpcContext,
  botId: string,
  change: keyof typeof LEFT_FOR_OWNER
): Promise<string | undefined> {
  if (forkSignInService().kind !== 'blackfish') {
    return undefined
  }
  if (forkLocalOwnerCaller(ctx) && !(await forkPairingAgentCaller(ctx, {}))) {
    await forkSyncBotShareLoginInvites(ctx.runtime, botId)
    return undefined
  }
  console.info('[bots] share list changed; its Blackfish Cloud invite is left for the owner', {
    botId,
    change,
    deviceId: ctx.pairedDeviceId ?? null
  })
  return `${LEFT_FOR_OWNER[change]} ${FORK_CLOUD_INVITES_OWNER_ONLY}`
}
