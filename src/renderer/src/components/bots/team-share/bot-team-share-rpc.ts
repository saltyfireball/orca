// The owner's share-list calls, on the host that runs the bot; each answers the bot as changed.
import { toast } from 'sonner'
import { publishBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { Bot } from '../../../../../shared/bot-types'

type TeamShareChange = 'bots.teamShares.add' | 'bots.teamShares.remove' | 'bots.teamShares.resend'

/** Shown on the host's answer, then the host is re-read. */
async function changeShares<Method extends TeamShareChange>(
  target: BotRef,
  method: Method,
  params: RpcSendParams<Method>
): Promise<RpcResultByMethod[Method]> {
  const { hostId } = target
  const endUpdate = beginBotHostUpdate(hostId)
  try {
    const answer = await callBotRpc(target, method, params)
    publishBots(
      readHostBots(hostId).map((entry) => (entry.id === target.id ? answer.bot : entry)),
      undefined,
      hostId
    )
    // Fork (BAD-2049): a share from a paired window leaves its Blackfish Cloud invite to the owner.
    if ('forkInviteNote' in answer && typeof answer.forkInviteNote === 'string') {
      toast.info(answer.forkInviteNote)
    }
    return answer
  } finally {
    await endUpdate()
  }
}

export function addBotTeamShare(
  bot: BotRef,
  emails: readonly string[],
  githubLogins: readonly string[] = []
): Promise<{ bot: Bot }> {
  // Fork (BAD-1987): GitHub logins only when there are some, so an older host reads the call as before.
  const logins = githubLogins.length > 0 ? { githubLogins } : {}
  return changeShares(bot, 'bots.teamShares.add', { botId: bot.id, emails, ...logins })
}

export function removeBotTeamShare(bot: BotRef, shareId: string): Promise<{ bot: Bot }> {
  return changeShares(bot, 'bots.teamShares.remove', { botId: bot.id, shareId })
}

/** emailed: false while the email still waits (its hourly limit, or an Orca Cloud without invites). */
export function resendBotTeamShare(
  bot: BotRef,
  shareId: string,
  emailOnly: boolean
): Promise<{ bot: Bot; emailed: boolean }> {
  return changeShares(bot, 'bots.teamShares.resend', { botId: bot.id, shareId, emailOnly })
}
