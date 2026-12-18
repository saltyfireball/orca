// BAD-1957 (FORK.md "Blackfish Cloud sign-in by invite"): `orca cloud invite add|list|revoke`, through
// the host's fork.cloudInvites.* RPC, which calls login.<domain> as that host's signed-in owner.
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  FORK_CLOUD_INVITES_ADD_METHOD,
  FORK_CLOUD_INVITES_LIST_METHOD,
  FORK_CLOUD_INVITES_REVOKE_METHOD,
  type ForkCloudInvite,
  type ForkCloudInvitesList
} from '../../shared/fork/blackfish-login-invites'

async function call<T>(ctx: HandlerContext, method: string, params: unknown) {
  return await ctx.client.call<T>(method, params).catch((error: unknown) => {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host has no Blackfish Cloud invites. Update it and try again.'
      )
    }
    throw error
  })
}

function required(ctx: HandlerContext, name: string, what: string): string {
  const value = getOptionalStringFlag(ctx.flags, name)?.trim()
  if (!value) {
    throw new RuntimeClientError('invalid_argument', `Name ${what}.`)
  }
  return value
}

const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

function inviteLine(invite: ForkCloudInvite): string {
  const state =
    invite.status === 'accepted'
      ? `accepted${invite.acceptedLogin ? ` by ${invite.acceptedLogin}` : ''}`
      : invite.status === 'pending'
        ? `pending until ${day(invite.expiresAt)}`
        : invite.status
  const from = invite.source === 'bot-share' ? '  (bot share)' : ''
  return `${invite.id}  ${invite.invitee}  ${state}${from}`
}

export function formatInvites(result: ForkCloudInvitesList): string {
  return result.invites.length === 0
    ? 'No invites yet. Invite someone with `orca cloud invite add <github-login|email>`.'
    : result.invites.map(inviteLine).join('\n')
}

export const FORK_CLOUD_INVITE_HANDLERS: Record<string, CommandHandler> = {
  'cloud invite add': async (ctx) => {
    const invitee = required(ctx, 'invitee', 'a GitHub login, id:<number> or email to invite')
    const response = await call<{ invite: ForkCloudInvite }>(ctx, FORK_CLOUD_INVITES_ADD_METHOD, {
      invitee
    })
    printResult(response, ctx.json, ({ invite }) => `Invited: ${inviteLine(invite)}`)
  },
  'cloud invite list': async (ctx) => {
    const response = await call<ForkCloudInvitesList>(
      ctx,
      FORK_CLOUD_INVITES_LIST_METHOD,
      undefined
    )
    printResult(response, ctx.json, formatInvites)
  },
  'cloud invite revoke': async (ctx) => {
    const target = required(ctx, 'target', 'the invite id or the person to revoke')
    const params = /^inv_[A-Za-z0-9_-]+$/.test(target) ? { id: target } : { invitee: target }
    const response = await call<{ revoked: number }>(ctx, FORK_CLOUD_INVITES_REVOKE_METHOD, params)
    printResult(response, ctx.json, ({ revoked }) =>
      revoked === 0
        ? 'No open invite matched.'
        : `Revoked ${revoked} invite${revoked === 1 ? '' : 's'}.`
    )
  }
}
