// Blackfish Cloud sign-in by invite (BAD-1957, FORK.md "Blackfish Cloud sign-in by invite"): list, add
// and revoke the signed-in owner's invites at login.<domain>, behind Settings > Cloud services and
// `orca cloud invite`. A bot's teammate (a share connection) is never let near them.
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import {
  FORK_CLOUD_INVITES_ADD_METHOD,
  FORK_CLOUD_INVITES_LIST_METHOD,
  FORK_CLOUD_INVITES_REVOKE_METHOD,
  ForkCloudInviteAddParams,
  ForkCloudInviteRevokeParams,
  type ForkCloudInvitesList
} from '../../../../../shared/fork/blackfish-login-invites'
import {
  addCloudInvite,
  ForkCloudInviteError,
  listCloudInvites,
  revokeCloudInvite
} from '../../../../fork/blackfish-cloud/login-invites'

async function asOwner<T>(ctx: RpcContext, run: () => Promise<T>): Promise<T> {
  if (ctx.callerScope?.kind === 'bot-share') {
    throw new InvalidArgumentError('Only the owner of this computer manages its invites.')
  }
  try {
    return await run()
  } catch (error) {
    throw error instanceof ForkCloudInviteError ? new InvalidArgumentError(error.message) : error
  }
}

export const FORK_CLOUD_INVITES_METHODS = [
  defineMethod({
    name: FORK_CLOUD_INVITES_LIST_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx): Promise<ForkCloudInvitesList> =>
      asOwner(ctx, async () => ({ invites: await listCloudInvites(ctx.runtime.botCloudAuth) }))
  }),
  defineMethod({
    name: FORK_CLOUD_INVITES_ADD_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: ForkCloudInviteAddParams,
    handler: async ({ invitee }, ctx) =>
      asOwner(ctx, async () => ({
        invite: await addCloudInvite(ctx.runtime.botCloudAuth, invitee)
      }))
  }),
  defineMethod({
    name: FORK_CLOUD_INVITES_REVOKE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: ForkCloudInviteRevokeParams,
    handler: async ({ id, invitee }, ctx) =>
      asOwner(ctx, async () => ({
        revoked: await revokeCloudInvite(
          ctx.runtime.botCloudAuth,
          id ? { id } : { invitee: invitee ?? '' }
        )
      }))
  })
]
