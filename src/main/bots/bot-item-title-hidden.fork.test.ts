// BAD-1986: an item title's hidden and direction characters show as [U+XXXX] marks in item mail, built
// from the real items store's owed mail, and in the ask banner. The stored title stays as written.
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { afterEach, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { makeTestBotItem } from '../../shared/bots/items/bot-item.test-fixture'
import type { BotItemBotActor, BotItemOwnerActor } from './items/bot-items-input'
import {
  botItemChangeMail,
  botItemMakerCommentMail,
  botItemRequestMail
} from './items/bot-items-mail-text'
import { migrateBotItems } from './items/bot-items-schema'
import { BotItemsStore } from './items/bot-items-store'
import { ensureKeptWaitingAsks } from './items/bot-item-waiting-ask-keep'
import { notifyBotItemQuestion } from './items/bot-item-question-notice'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'helper', chatId: 'chat-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const TITLE = 'Ship the \u202Egnorw\u202C fix\u200B now'
const MARKED = 'Ship the [U+202E]gnorw[U+202C] fix[U+200B] now'
const RAW = /[\u200B\u202C\u202E]/

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function setup() {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  ensureKeptWaitingAsks(db)
  const store = new BotItemsStore(db, false)
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: TITLE,
      status: 'working',
      links: []
    },
    AGENT,
    1_000
  )
  return { store, uid }
}

it("quotes the marked title in an owner comment's mail, and keeps the stored title", () => {
  const { store, uid } = setup()
  store.ownerComment(uid, 'Looks good.', OWNER, [], 2_000)
  const mail = botItemChangeMail(
    store.owedMail(0).mails.at(-1)!.changes,
    botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS)
  )!
  expect(mail.subject).toBe(`Your owner commented (item 1 "${MARKED}")`)
  expect(mail.body).toContain(`item 1 "${MARKED}"`)
  expect(`${mail.subject}${mail.body}`).not.toMatch(RAW)
  expect(store.get(uid)?.title).toBe(TITLE)
})

it("quotes the marked title in a maker's comment mail and a request mail", () => {
  const maker = botItemMakerCommentMail({ number: 4, title: TITLE }, 'Planner', 'One more thing.')
  expect(maker.subject).toBe(`Planner commented (item 4 "${MARKED}")`)
  const request = botItemRequestMail({ uid: 'u-1', title: TITLE, doneMeans: null })
  expect(request.subject).toBe(`New item: ${MARKED}`)
  expect(`${maker.body}${request.body}`).not.toMatch(RAW)
})

it("marks the title in the ask's banner", () => {
  const notify = vi.fn()
  const asked = { id: 7, kind: 'status', data: { from: 'working', to: 'needs_you' } }
  notifyBotItemQuestion(
    { notify } as never,
    makeTestBot({ id: AGENT.botId, name: 'Helper' }),
    makeTestBotItem(1, { title: TITLE, status: 'needs_you' }),
    [asked as never]
  )
  const body = String(notify.mock.calls[0]?.[0]?.body)
  expect(body).toBe(`#1 ${MARKED}`)
})
