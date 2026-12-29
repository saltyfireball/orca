// Who a bot is shared with, by Orca account or invited email: its owner adds and removes them in Orca.
import { randomUUID } from 'node:crypto'
import { parseBotAvatar } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import {
  withBotShareInvites,
  withBotShareRenewed,
  withBotSharesEmailed
} from '#shared/bots/sharing/bot-team-shares'
import {
  BotTeamSharesAdd,
  BotTeamSharesRemove,
  BotTeamSharesResend
} from '#shared/rpc-contract/bots-team-shares-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'
import { removeBotShare } from '../../../../../bots/team-share/bot-share-access'
import { sendBotInviteEmail } from '../../../../../bots/team-share/bot-invite-email'
import { forkEndRemovedTeammateLinks } from '../../../../../fork/removed-teammate-links/removed-teammate-links'
import { forkSyncBotShareInvitesAsOwner } from '../../../../../fork/blackfish-cloud/bot-share-invite-owner'
import {
  forkGitHubSharesAllowed,
  forkWithGitHubShares,
  GITHUB_SHARE_NEEDS_BLACKFISH
} from '../../../../../fork/blackfish-cloud/github-share-invites'

const OWNER_ONLY = 'Only your owner shares you with people, in Orca.'

/** Sharing is the owner's alone: never an agent's CLI, nor a teammate (admission refuses them too). */
function sharerOnly(context: RpcContext): void {
  ownerOnly(context, OWNER_ONLY)
  if (context.callerScope?.kind === 'bot-share') {
    throw new InvalidArgumentError(OWNER_ONLY)
  }
  // Off, the share list stays as stored until sharing is back.
  requireTeamSharing()
}

/** Emails each invite and marks the ones that went out; the share reaches them in Orca either way. */
async function emailInvites(
  context: RpcContext,
  bot: Bot,
  invites: readonly { shareId: string; email: string }[]
): Promise<{ bot: Bot; emailed: string[] }> {
  // One at a time: the cloud sends one invite per sharer at once and answers a second with 429.
  const avatar = parseBotAvatar(bot.avatar)
  const mascot = avatar?.kind === 'mascot' ? avatar.id : undefined
  const emailed: string[] = []
  for (const invite of invites) {
    const email = { to: invite.email, agentName: bot.name, ...(mascot ? { mascot } : {}) }
    if (await sendBotInviteEmail(context.runtime.botCloudAuth, email)) {
      emailed.push(invite.shareId)
    }
  }
  if (emailed.length === 0) {
    return { bot, emailed }
  }
  const at = Date.now()
  const marked = await context.runtime.bots.update(bot.id, (saved) => ({
    shares: withBotSharesEmailed(saved.shares ?? [], new Set(emailed), at)
  }))
  return { bot: marked, emailed }
}

export const BOT_TEAM_SHARES_METHODS = [
  defineMethod({
    name: 'bots.teamShares.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesAdd,
    // added: the invites made now, each emailed before the answer; emails already on the list are kept.
    handler: async ({ botId, emails, githubLogins }, context) => {
      sharerOnly(context)
      if (emails.length === 0 && !githubLogins?.length) {
        throw new InvalidArgumentError('Give an email address.')
      }
      if (!forkGitHubSharesAllowed(githubLogins)) {
        throw new InvalidArgumentError(GITHUB_SHARE_NEEDS_BLACKFISH) // Fork (BAD-1987)
      }
      const minted = new Set<string>()
      const mint = () => {
        const shareId = randomUUID()
        minted.add(shareId)
        return { shareId, addedAt: Date.now() }
      }
      const saved = await context.runtime.bots.update(botId, (current) => ({
        shares: forkWithGitHubShares(
          withBotShareInvites(current.shares ?? [], emails, mint),
          githubLogins,
          mint
        )
      }))
      const made = (saved.shares ?? []).filter(
        (share): share is Extract<BotShare, { kind: 'invite' }> =>
          share.kind === 'invite' && minted.has(share.shareId)
      )
      const { bot, emailed } = await emailInvites(context, saved, made)
      // BAD-1957: their sign-in invite; BAD-2049: only from the owner's own window or terminal.
      const forkInviteNote = await forkSyncBotShareInvitesAsOwner(context, botId, 'add')
      console.info('[bots] people added to the share list', {
        botId,
        count: minted.size,
        emailed: emailed.length,
        deviceId: context.pairedDeviceId ?? null
      })
      return {
        bot,
        added: (bot.shares ?? []).filter((share) => minted.has(share.shareId)),
        ...(forkInviteNote ? { forkInviteNote } : {})
      }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.resend',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesResend,
    handler: async ({ botId, shareId }, context) => {
      sharerOnly(context)
      const saved = context.runtime.bots.list().find((entry) => entry.id === botId)
      const invite = saved?.shares?.find((share) => share.shareId === shareId)
      // A declined account is asked again under a new share id: its old one is never offered again.
      if (saved && invite?.kind === 'account' && invite.declinedAt !== undefined) {
        const bot = await context.runtime.bots.update(botId, (current) => ({
          shares: [
            ...withBotShareRenewed(current.shares ?? [], shareId, () => ({
              shareId: randomUUID(),
              addedAt: Date.now()
            }))
          ]
        }))
        return { bot, emailed: false }
      }
      if (!saved || invite?.kind !== 'invite') {
        throw new InvalidArgumentError('That invite is no longer on the share list.')
      }
      const { bot, emailed } = await emailInvites(context, saved, [invite])
      return { bot, emailed: emailed.length > 0 }
    }
  }),
  defineMethod({
    name: 'bots.teamShares.remove',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTeamSharesRemove,
    handler: async ({ botId, shareId }, context) => {
      sharerOnly(context)
      const bot = await removeBotShare(
        {
          update: (id, edit) => context.runtime.bots.update(id, edit),
          devices: context.runtime.botShareDevices,
          automations: {
            list: () => context.runtime.listAutomationsForScope().automations,
            pause: async (ids) => {
              const results = await context.runtime.updateAutomations(
                ids.map((id) => ({ id, updates: { enabled: false } }))
              )
              for (const result of results) {
                if ('error' in result) {
                  console.warn('[bots] could not pause a removed teammate’s automation', {
                    botId,
                    automationId: result.id
                  })
                }
              }
            }
          }
        },
        botId,
        shareId
      )
      await context.runtime.parts.workspaceRemoval.teammateWorkspaceEnding.endUnshared()
      // BAD-1957: revokes their invite; BAD-2049: only from the owner's own window or terminal.
      const inviteNote = await forkSyncBotShareInvitesAsOwner(context, botId, 'remove')
      // BAD-2218: ends the Telegram and Lark links they made.
      const linksNote = await forkEndRemovedTeammateLinks(context.runtime, botId)
      const forkInviteNote = [linksNote, inviteNote].filter(Boolean).join(' ')
      console.info('[bots] person removed from the share list', {
        botId,
        shareId,
        deviceId: context.pairedDeviceId ?? null
      })
      return { bot, ...(forkInviteNote ? { forkInviteNote } : {}) }
    }
  })
]
