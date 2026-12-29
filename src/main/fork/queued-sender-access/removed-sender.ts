// BAD-2165: who may still ask a bot, looked up as a waiting message's turn comes. Loaded on demand by
// install-queued-sender-access.ts, since it brings the Telegram, Lark and bot code with it.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { botLarkApps, botTelegramBots, type Bot } from '#shared/bot-types'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type { ConnectorMessageAsker } from '#shared/connector-message-asker'
import { botSharedWithAccount } from '../../bots/team-share/bot-share-access'
import { parseLarkConversationExternalId } from '../../lark/lark-message-text'
import { localGroupAllowed, localSenderRole } from '../../local-connectors/sender-role'
import { parseTelegramConversationExternalId } from '../../telegram/telegram-addressing'
import { forkMessageShares } from './message-shares'

export type ForkAccessBot = Pick<
  Bot,
  'id' | 'folderWorkspaceId' | 'members' | 'shares' | 'telegramBots' | 'larkApps'
>
export type ForkSentBody = Pick<
  AgentJournalMessageItem,
  'asker' | 'carriedAskers' | 'connectorConversation' | 'typedBy'
>

/** The name of a sender who may no longer ask the bot, or null while everyone who sent it may.
 *  `workspaceId` is the chat's, whose bot a replaced Telegram link is looked up on. */
export function forkFindRemovedSender(
  bots: readonly ForkAccessBot[],
  body: ForkSentBody,
  workspaceId: string | undefined
): string | null {
  const { asker, typedBy } = body
  if (forkMessageShares(typedBy).some((share) => !botSharedWithAccount(bots, share))) {
    return (typedBy?.by === 'device' && typedBy.account) || UNNAMED
  }
  const externalId = body.connectorConversation?.externalId
  // The owner's own message goes whatever it carries: its turn acts for the least trusted of them.
  if (!asker || !externalId || asker.role === 'owner') {
    return null
  }
  const removed = [asker, ...(body.carriedAskers ?? [])].find(
    (each) => each && each.role !== 'owner' && !mayStillAsk(bots, each, externalId, workspaceId)
  )
  return removed ? removed.name || UNNAMED : null
}

const UNNAMED = 'The person who sent it'

/** Only Telegram and Feishu or Lark keep who may ask on this computer; other apps' clouds decide. */
function mayStillAsk(
  bots: readonly ForkAccessBot[],
  asker: ConnectorMessageAsker,
  externalId: string,
  workspaceId: string | undefined
): boolean {
  if (asker.source === 'telegram') {
    const at = parseTelegramConversationExternalId(externalId)
    if (!at) {
      return true
    }
    const linked = bots.find((bot) => hasTelegramLink(bot, at.telegramBotId))
    if (linked) {
      return onList(linked, asker, at.telegramBotId, String(at.chatId))
    }
    // Reconnect moves a link's people to the bot's link that replaced it.
    const home = botOfHomeWorkspace(bots, workspaceId)
    return (
      home !== null &&
      botTelegramBots(home).some((link) =>
        onList(home, asker, link.telegramBotId, String(at.chatId))
      )
    )
  }
  if (asker.source === 'lark') {
    const at = parseLarkConversationExternalId(externalId)
    const linked = at && bots.find((bot) => botLarkApps(bot).some((app) => app.appId === at.appId))
    return !at || (!!linked && onList(linked, asker, at.appId, asker.place.id))
  }
  return true
}

const hasTelegramLink = (bot: ForkAccessBot, id: string) =>
  botTelegramBots(bot).some((link) => link.telegramBotId === id)

/** As at admission: by name, or as someone in a group on Who can ask, which lets no other bot ask. */
const onList = (
  bot: ForkAccessBot,
  asker: ConnectorMessageAsker,
  accountId: string,
  chatId: string
): boolean =>
  localSenderRole(bot, asker.source, accountId, null, asker.userId) !== null ||
  (asker.app !== true && localGroupAllowed(bot, asker.source, accountId, chatId))
