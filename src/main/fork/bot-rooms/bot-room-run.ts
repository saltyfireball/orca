// Fork (BAD-1140): an automation run named a session. A room member session takes a run only through
// the room's framed delivery. bot-automation-sessions.ts sits at its line cap, so its member check
// comes through here with the hook.
import type { BotAutomationSessionDependencies } from '../../bots/runs/bot-automation-sessions'
import type { BotRunFields } from '../../bots/runs/bot-run-message-body'
import type { BotRunSend } from '../../bots/runs/bot-run-turn-watch'
import type { Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'

export { isBotGroupMemberSession }

type SessionSend = Awaited<ReturnType<BotAutomationSessionDependencies['chats']['sendToSession']>>

export async function forkSessionRun(
  deps: Pick<BotAutomationSessionDependencies, 'chats' | 'sendToGroupRoom'>,
  took: (send: SessionSend) => BotRunSend,
  bot: Bot,
  sessionId: string,
  text: string,
  run?: BotRunFields
): Promise<BotRunSend> {
  return isBotGroupMemberSession(sessionId)
    ? deps.sendToGroupRoom(bot, sessionId, text, run)
    : took(await deps.chats.sendToSession(bot.id, sessionId, text, run))
}
