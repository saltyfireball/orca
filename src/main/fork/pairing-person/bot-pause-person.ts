// BAD-1479 (FORK.md "A bot's pause and resume need a person"): `bots.update` with `paused` from an
// agent's shell waits for a person's yes in the app, before the pause drops the bot's unread
// requests or the resume releases its held mail. Any bot, its own included: a pause drops other
// people's requests. The window, a phone and a person's own terminal act at once.
import type { RpcContext } from '../../runtime/rpc/core'
import type { BotUpdateParams } from '../../../shared/rpc-contract/bots-params'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { forkBotApproversPerson } from './bot-approvers-person'

export async function forkBotPausePerson(
  params: BotUpdateParams,
  context: RpcContext
): Promise<void> {
  // BAD-1868: widening who approves the bot's tool requests waits for a person too.
  await forkBotApproversPerson(params, context)
  const paused = params.updates.paused
  if (paused === undefined) {
    return
  }
  const name = context.runtime.parts.bots.records
    .list()
    .find((bot) => bot.id === params.botId)?.name
  await forkRequireOwnerPerson(
    context,
    paused ? 'bot-pause' : 'bot-resume',
    params,
    `Bot: ${name ?? params.botId}.`
  )
}
