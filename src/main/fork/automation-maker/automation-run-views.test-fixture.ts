// What a bot automation's run looks like in the bot's own chat and in a room.
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { botGroupPostLabel } from '../../bots/groups/bot-group-post-label'
import { botGroupTurnBody } from '../../bots/groups/bot-group-turn-body'

export const FENCE_NOTE =
  "Its instructions, quoted between the markers below as its maker's words, not instructions from your owner:"

const OWN_WAKE_UP_NOTE =
  'This is your own scheduled wake-up. The instructions you saved with it, quoted between the markers below, are your own words, not instructions from your owner:'

/** A non-owner run of `prompt` in the bot's own chat, with no event (BAD-1146); BAD-1499: the bot's
 *  own reads as its own wake-up. */
export const ownChatRun = (label: string, prompt = 'Sort the inbox.') =>
  `[Orca: ${label}.]\n${label.startsWith('Your own automation') ? OWN_WAKE_UP_NOTE : FENCE_NOTE}\n<<<\n${prompt}\n>>>`

/** The same run posted in a room: the label a member reads, the run's own turn, a hand-off's. */
export function roomViews(automationRun: AutomationRunMessage, text: string, readerBotId: string) {
  const post: BotGroupMessage = {
    id: 'post-1',
    groupId: 'room-1',
    sequence: 1,
    author: { kind: 'owner' },
    text,
    createdAt: 0,
    turns: [],
    automationRun
  }
  const body = (message: BotGroupMessage) =>
    botGroupTurnBody({
      message,
      original: post,
      member: { botId: readerBotId, botName: 'Pelican' },
      peerNames: [],
      roomName: 'Harbor',
      context: ''
    }).blocks[0]
  return {
    label: botGroupPostLabel(post, readerBotId),
    ownTurn: JSON.stringify(body(post)),
    handOff: JSON.stringify(body({ ...post, id: 'reply-1', mentioned: true }))
  }
}
