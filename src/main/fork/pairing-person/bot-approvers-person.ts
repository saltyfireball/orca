// BAD-1868 (FORK.md "Who can approve a bot's tool requests in chat apps"): `bots.update` that lets
// everyone who can ask approve the bot's tool requests waits for a person when an agent asks, and a
// teammate's Orca (a shared bot) may not change it. Back to the owner alone needs no one.
import type { RpcContext } from '../../runtime/rpc/core'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import type { BotUpdateParams } from '../../../shared/rpc-contract/bots-params'
import { botShareScopeOf } from '../../bots/team-share/bot-share-chats'
import { forkRequireOwnerPerson } from './pairing-person-rpc'

export async function forkBotApproversPerson(
  params: BotUpdateParams,
  context: RpcContext
): Promise<void> {
  const approvers = params.updates.forkApprovers
  if (approvers === undefined) {
    return
  }
  if (botShareScopeOf(context)) {
    throw new InvalidArgumentError("Only the owner changes who approves a bot's tool requests.")
  }
  if (approvers !== 'askers') {
    return
  }
  const name = context.runtime.parts.bots.records
    .list()
    .find((bot) => bot.id === params.botId)?.name
  await forkRequireOwnerPerson(
    context,
    'bot-approvers',
    params,
    `Bot: ${name ?? params.botId}. Everyone who can ask it could approve its tool requests.`
  )
}
