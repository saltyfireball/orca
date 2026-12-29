// BAD-1152 proof: an item mail tells a custom ACP agent who wrote its comments, from the host's
// record of each comment: `owner` only for one written in this computer's own window; the owner
// token's, a paired device's and a bot's are named as such, a mix is `unknown`, and a mail from
// any other sender carries none whatever its payload says. Real: the item store, the owner panel's
// actor, the orchestration mail table and the mail-to-chat builder.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { FORK_OWNER_TOKEN_DEVICE } from '../../../shared/fork/owner-token'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import type { BotItemOwnerActor } from '../../bots/items/bot-items-input'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { structuredMailMessage } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import type { RpcContext } from '../../runtime/rpc/core'
import { ownerActor } from '../../runtime/rpc/methods/bots/items/owner-person'
import { forkCustomAcpTurnMeta } from '../custom-acp-agents/custom-acp-turn-author'
import { forkItemMailCommentBy } from './item-comment-by'

let dir = ''
let items: BotItemsStore
let db: OrchestrationDb
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-item-comment-by-'))
  items = BotItemsStore.open(join(dir, 'items.sqlite'))
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  items.dispose()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const BOT = { kind: 'bot', botId: 'bot-lantern', chatId: 'chat-home' } as const

/** The owner panel's actor for a caller, as `bots.items` owner writes take it. */
function panelActor(context: Pick<RpcContext, 'caller' | 'pairedDeviceId'>): BotItemOwnerActor {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actor reads only the caller, the paired device and whether bots are on.
  return ownerActor({
    ...context,
    runtime: {
      parts: {
        host: { pairedDeviceAccount: () => null },
        bots: { records: { assertEnabled: () => {} } }
      }
    }
  } as never)
}

let mails = 0
/** The comments by `actors` on a new item, mailed and read as the bot's chat reads it. */
function authorOfMail(
  actors: readonly (BotItemOwnerActor | typeof BOT)[],
  from = BOT_ITEM_MAIL_SENDER
) {
  const { uid } = items.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: 'Home Chat' },
      title: 'Check the harbor lights',
      status: 'planned',
      links: []
    },
    BOT
  )
  for (const actor of actors) {
    if (actor.kind === 'owner') {
      items.ownerComment(uid, 'Looks right, go ahead.', actor)
    } else {
      items.comment(uid, 'Noted.', actor)
    }
  }
  const owed = items.owedMail(0).mails.find((mail) => mail.changes[0]?.item.uid === uid)!
  items.markMailSent(owed.changes.map(({ event }) => event.id))
  mails += 1
  const id = `mail-${mails}`
  db.messages.insertMessage({
    id,
    from,
    to: 'orca_session_id:chat-home',
    type: 'status',
    subject: 'Item changed',
    body: 'An item changed.',
    payload: JSON.stringify({ botItems: [], ...forkItemMailCommentBy(owed.changes) }),
    // Only Orca writes as orca:items (the mail table refuses anyone else), as sendBotItemMail does.
    ...(from === BOT_ITEM_MAIL_SENDER ? { orcaAuthored: 'item-mail' as const } : {})
  })
  const { body } = structuredMailMessage({
    db,
    mailboxHandle: 'orca_session_id:chat-home',
    dispatchId: null,
    message: db.inbox.getMessageById(id)!,
    cliCommand: 'orca',
    senderSnapshot: () => ({ name: null, agent: null }),
    followUp: undefined
  })
  return forkCustomAcpTurnMeta('custom-acp', body, { origin: 'host' })?.orca.author
}

it("names who wrote an item mail's comments from the host record", () => {
  const window = panelActor({ caller: { kind: 'desktop' } })
  const phone = panelActor({
    caller: { kind: 'paired-device', deviceId: 'dev-phone' },
    pairedDeviceId: 'dev-phone'
  })
  const token: BotItemOwnerActor = { kind: 'owner', device: FORK_OWNER_TOKEN_DEVICE }
  expect(authorOfMail([window])).toEqual({
    kind: 'mail',
    from: BOT_ITEM_MAIL_SENDER,
    commentBy: 'owner'
  })
  expect(authorOfMail([token])).toMatchObject({ commentBy: 'owner-token' })
  expect(authorOfMail([phone])).toMatchObject({ commentBy: 'device' })
  // Each owner comment is mailed on its own; changes that mix writers read unknown.
  const { uid } = items.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: 'Home Chat' },
      title: 'Count the buoys',
      status: 'planned',
      links: []
    },
    BOT
  )
  items.ownerComment(uid, 'One.', window)
  items.ownerComment(uid, 'Two.', token)
  const mixed = items
    .owedMail(0)
    .mails.flatMap((mail) => mail.changes.filter((change) => change.item.uid === uid))
  expect(forkItemMailCommentBy(mixed)).toEqual({ forkCommentBy: 'unknown' })
  // Only Orca's item mail is read: the same payload from another sender names no one.
  expect(authorOfMail([window], 'term_forger')).toEqual({ kind: 'mail', from: 'term_forger' })
})
