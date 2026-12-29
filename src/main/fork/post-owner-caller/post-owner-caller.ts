// BAD-1971 (FORK.md "A bot posts to its owner only as itself"): upstream's connector.postOwner
// (`orca bot post --to owner`) puts a message in the owner's Telegram, Feishu or Lark or iMessage
// DM under any bot the params name. An agent may post only as the bot whose chat it runs in (the
// session the dispatcher verified, never the params); a paired computer's call waits for a person;
// while Pause all is engaged every caller but the person's window or phone is refused.
import type { Bot } from '../../../shared/bot-types'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import {
  forkRequirePairingPerson,
  forkSocketCallerAgent,
  type GateContext
} from '../pairing-person/pairing-person-gate'

type PostOwnerContext = GateContext & Pick<RpcContext, 'pairedDeviceId'>

/** Returns when this caller may post to the owner as `bot`; throws the refusal otherwise. */
export async function forkPostOwnerCaller(context: PostOwnerContext, bot: Bot): Promise<void> {
  if (isPersonCaller(context) && !context.plugin) {
    return
  }
  const paused = forkPauseAllRefusal()
  if (paused) {
    throw new InvalidArgumentError(`${paused} Nothing was posted to the owner as bot ${bot.name}.`)
  }
  if (context.caller?.kind === 'paired-device' || context.pairedDeviceId !== undefined) {
    await forkRequirePairingPerson(
      context,
      'bot-post-owner',
      { transportAgent: "the orca CLI on a paired computer, posting to the owner's DM" },
      `Post to the owner's chat-app DM as bot ${bot.name} (${bot.id}).`
    )
    return
  }
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const own = session ? botOfSession(context.runtime.parts.bots.records, session) : null
  if (own?.id === bot.id) {
    return
  }
  // No verified chat: a person's own terminal goes, an agent found by its process tree does not.
  if (!session && !context.plugin && !(await forkSocketCallerAgent(context))) {
    return
  }
  throw new InvalidArgumentError(
    own
      ? `Refused: an agent posts to the owner only as its own bot. This chat is bot ${own.name}'s, not bot ${bot.name}'s; run it without --bot.`
      : `Refused: an agent posts to the owner only as its own bot, from that bot's chat. This caller is no chat of bot ${bot.name}.`
  )
}
