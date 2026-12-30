// BAD-2262 (FORK.md "A waiting message is checked again before its turn"): item mail names the teammate
// who wrote its comment, and a comment whose writer has since lost the bot is never handed to it.
// The mail counts as dropped and the item says so; the owner's mail and anyone else's goes on.
// Keep electron out of this file: orcad loads it.
import { inlineUntrusted } from '#shared/quoted-text-fence'
import { forkShownText } from '#shared/fork/question-visible-text'
import type { Bot } from '#shared/bot-types'
import type { BotItemActor } from '#shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import { parseBotItemMailOwner } from '#shared/bots/items/bot-item-owner'
import { botSharedWithAccount } from '../../bots/team-share/bot-share-access'
import type { BotItemsHost } from '../../bots/items/bot-items-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import type { StructuredMailOwner } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'

type ItemMailWriter = { botId: string; accountId: string; name: string; items: string[] }

type WriterBots = {
  records: { list: () => readonly Pick<Bot, 'id' | 'shares'>[] }
  botItems: Pick<BotItemsHost, 'existingStore' | 'changed'>
}

/** The payload field of a mail whose comments one teammate wrote over their share. */
export function forkItemMailWriter(
  changes: readonly { event: { kind: string; actor: BotItemActor }; item: { uid: string } }[]
): { forkWriter?: ItemMailWriter } {
  const comments = changes.filter(({ event }) => event.kind === 'commented')
  const people = comments.map(({ event }) =>
    event.actor.kind === 'owner' ? event.actor.person : undefined
  )
  const first = people[0]
  if (!first?.share || people.some((one) => one?.accountId !== first.accountId)) {
    return {}
  }
  const { share: botId, accountId, name } = first
  const items = [...new Set(comments.map(({ item }) => item.uid))]
  return { forkWriter: { botId, accountId, name, items } }
}

/** The mail's writer from its host-written payload; null when it names none. */
function writerOf(mail: Pick<MessageRow, 'from_handle' | 'payload'>): ItemMailWriter | null {
  if (mail.from_handle !== BOT_ITEM_MAIL_SENDER || !mail.payload?.includes('"forkWriter"')) {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only Orca writes mail from this sender, with forkItemMailWriter's field.
    return (JSON.parse(mail.payload) as { forkWriter?: ItemMailWriter }).forkWriter ?? null
  } catch {
    return null
  }
}

/** Drops the unread mail among `ids` whose writer lost the bot; the ids no chat may be handed. */
function dropRemovedWriters(
  bots: WriterBots,
  db: OrchestrationDb,
  ids: readonly string[]
): ReadonlySet<string> {
  const refused = new Set<string>()
  for (const id of ids) {
    const mail = id.startsWith(BOT_ITEM_MAIL_ID_PREFIX) ? db.inbox.getMessageById(id) : undefined
    const writer = mail && writerOf(mail)
    // A bot not in the list is deleted or not read yet, which says nothing of its shares.
    const list = writer ? bots.records.list() : []
    if (
      !mail ||
      !writer ||
      !list.some((bot) => bot.id === writer.botId) ||
      botSharedWithAccount(list, writer)
    ) {
      continue
    }
    refused.add(id)
    if (!mail.read) {
      db.inbox.markAsRead([id], { kind: 'dropped', why: 'sender-removed' })
      void noteNotSent(bots, writer, parseBotItemMailOwner(mail.payload)?.botId ?? writer.botId)
    }
  }
  return refused
}

async function noteNotSent(
  bots: WriterBots,
  writer: ItemMailWriter,
  ownerBotId: string
): Promise<void> {
  try {
    const store = await bots.botItems.existingStore()
    const name = forkShownText(inlineUntrusted(writer.name, 120)) || 'The person who wrote it'
    const text = `${name} no longer has access to this bot, so their comment was not sent to it.`
    for (const uid of store ? writer.items : []) {
      await store!.orcaComment(uid, text, 'sender-removed')
    }
    bots.botItems.changed(writer.items.map((uid) => ({ uid, ownerBotId })))
  } catch (error) {
    console.warn('[bots] could not note a comment that was not sent', error)
  }
}

/** The mail owner's rules with the writer check before them, at selection and as a card's turn comes. */
export function forkItemMailWriterOwner(
  owner: StructuredMailOwner,
  bots: WriterBots,
  getDb: () => OrchestrationDb | null
): StructuredMailOwner {
  return {
    mailHeld: owner.mailHeld,
    beforeSend: owner.beforeSend,
    narrowBatch: (sessionId, messages, mailbox) => {
      const db = getDb()
      const refused = db
        ? dropRemovedWriters(
            bots,
            db,
            messages.map(({ id }) => id)
          )
        : new Set<string>()
      if (refused.size === 0) {
        return owner.narrowBatch(sessionId, messages, mailbox)
      }
      const rest = messages.filter(({ id }) => !refused.has(id))
      return { ...owner.narrowBatch(sessionId, rest, mailbox), dropped: true }
    }
  }
}

/** The same check for an agent that reads its mail itself. */
export function forkDropRemovedWriterMail(bots: WriterBots, db: OrchestrationDb): void {
  const waiting = db.inbox.getUnreadMessagesByIdPrefix(BOT_ITEM_MAIL_ID_PREFIX.replace(/_$/, ''))
  dropRemovedWriters(
    bots,
    db,
    waiting.map(({ id }) => id)
  )
}
