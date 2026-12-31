// BAD-2262: a teammate's comment on a bot's item that waited behind a long turn is not handed to the
// bot once their share is gone, and the item says so. Real: the owner panel's actor, the item store,
// item mail, the orchestration database, the runtime's mail delivery and check, and the chat host's queue.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { structuredMailMessage } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import type { RpcContext } from '../../runtime/rpc/core'
import { ownerActor } from '../../runtime/rpc/methods/bots/items/owner-person'
import { sendBotItemMail } from '../../runtime/rpc/methods/bots/items/items-mail'
import {
  createOrchestrationRpcHarness,
  type OrchestrationRpcState
} from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { forkMessageWordsFor } from '../inert-mentions/codex-message-words'

const ROBIN = 'acct-robin'
const BOX = `orca_session_id:${SESSION}`
const NOT_SENT = 'Robin no longer has access to this bot, so their comment was not sent to it.'

const harness = createOrchestrationRpcHarness()
let dir = ''
let items: BotItemsStore
let app: OrchestrationRpcState
let rig: QueuedMessageTestRig
let bot: Bot
let item = ''
let working = ''

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fork-item-mail-writer-'))
  items = BotItemsStore.open(join(dir, 'items.sqlite'))
  app = harness.setup(false)
  const { bots, chatHost, mail } = app.runtime.parts
  // The rig's host is the running one.
  vi.spyOn(chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { queuedAgentMessageOwed: (id, from) => mail.structuredSessionMail.owed(id, from) }
  })
  setStructuredAgentSessionHost(rig.host)
  bot = makeTestBot({
    id: 'bot-1',
    chatSessionId: SESSION,
    shares: [
      {
        kind: 'account',
        shareId: 's1',
        accountId: ROBIN,
        name: 'Robin',
        email: 'robin@example.com',
        addedAt: 1,
        acceptedAt: 1
      }
    ]
  })
  vi.spyOn(bots.records, 'list').mockImplementation(() => [bot])
  vi.spyOn(bots.records, 'assertEnabled').mockImplementation(() => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same store, without the worker its calls run in.
  const store = items as unknown as BotItemsRemote
  vi.spyOn(bots.botItems, 'openedStore').mockReturnValue(store)
  vi.spyOn(bots.botItems, 'existingStore').mockResolvedValue(store)
  item = items.add(
    {
      ownerBotId: bot.id,
      chatId: SESSION,
      source: { kind: 'home', title: 'Home Chat' },
      title: 'Check the harbor lights',
      status: 'working',
      links: []
    },
    { kind: 'bot', botId: bot.id, chatId: SESSION }
  ).uid
  working = await rig.workingSend()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  harness.cleanup()
  items.dispose()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

/** A comment written in the item's panel by the owner or the teammate, mailed to the bot's chat. */
async function comments(who: 'owner' | 'robin', text: string): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actor reads only the caller and the runtime.
  const context = {
    runtime: app.runtime,
    ...(who === 'owner'
      ? { caller: { kind: 'desktop' } }
      : {
          caller: { kind: 'paired-device', deviceId: 'dev-robin' },
          pairedDeviceId: 'dev-robin',
          callerScope: { kind: 'bot-share', botId: bot.id, accountId: ROBIN, workspaceTier: true }
        })
  } as unknown as RpcContext
  items.ownerComment(item, text, ownerActor(context))
  for (const owed of items.owedMail(0).mails) {
    expect(await sendBotItemMail(app.runtime, owed)).toBe(true)
    items.markMailSent(owed.changes.map(({ event }) => event.id))
  }
}

const reached = (text: string) =>
  rig.dispatch.mock.calls.some(([input]) => JSON.stringify(input.body).includes(text))

const waiting = (count: number) =>
  vi.waitFor(async () => expect(await rig.drafts()).toHaveLength(count))

const thread = () =>
  items
    .events(item, 0, 50)
    .filter(({ kind }) => kind === 'commented')
    .map(({ data }) => data.text)

const unshare = () => {
  bot = { ...bot, shares: [] }
}

it('does not hand over the comment of a teammate removed during the turn, and the item says so', async () => {
  await comments('robin', 'FROM ROBIN')
  await waiting(1)
  unshare()
  await rig.settleAccepted(working, 'done')
  await vi.waitFor(() => expect(thread()).toEqual(['FROM ROBIN', NOT_SENT]))
  await waiting(0)
  await comments('owner', 'FROM OLIVE')
  await vi.waitFor(() => expect(reached('FROM OLIVE')).toBe(true))
  expect(reached('FROM ROBIN')).toBe(false)
})

it("still hands over the owner's comment that waited in the same card", async () => {
  // The first is not announced, so one card carries both.
  const arrived = vi
    .spyOn(app.runtime.parts.mail, 'notifyMessageArrived')
    .mockReturnValue(undefined)
  await comments('robin', 'FROM ROBIN')
  arrived.mockRestore()
  await comments('owner', 'FROM OLIVE')
  await waiting(1)
  unshare()
  await rig.settleAccepted(working, 'done')
  await vi.waitFor(() => expect(reached('FROM OLIVE')).toBe(true))
  expect(reached('FROM ROBIN')).toBe(false)
  expect(thread()).toEqual(['FROM ROBIN', 'FROM OLIVE', NOT_SENT])
})

it('hands over the comment of a teammate who still has the bot', async () => {
  await comments('robin', 'FROM ROBIN')
  await waiting(1)
  await rig.settleAccepted(working, 'done')
  await vi.waitFor(() => expect(reached('FROM ROBIN')).toBe(true))
  expect(thread()).toEqual(['FROM ROBIN'])
})

it.each([
  ['a removed teammate', true],
  ['a current teammate', false]
])('a check in the running turn reads the comment of %s: refused %s', async (_who, removed) => {
  await comments('robin', 'FROM ROBIN')
  if (removed) {
    unshare()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the chat as its own CLI call names it.
  const context = {
    ...app.ctx,
    orchestrationCaller: {
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: SESSION,
      sessionId: SESSION,
      workspaceId: 'home-1'
    }
  } as unknown as RpcContext
  const read = await harness.call('orchestration.check', { terminal: BOX }, context)
  expect(JSON.stringify(read).includes('FROM ROBIN')).toBe(!removed)
})

it("escapes the $name of a title the owner did not write in mail about the owner's own comment (BAD-2301)", async () => {
  vi.spyOn(app.runtime.parts.mail, 'notifyMessageArrived').mockReturnValue(undefined)
  const byBot = { kind: 'bot', botId: bot.id, chatId: SESSION } as const
  /** The mail about the owner's `text` on the item, as a Codex chat is sent it. */
  const codexReads = async (text: string) => {
    await comments('owner', text)
    const message = app.db.inbox.getUnreadMessages(BOX).at(-1)!
    const { body } = structuredMailMessage({
      db: app.db,
      mailboxHandle: BOX,
      dispatchId: null,
      message,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: null, agent: null }),
      followUp: undefined
    })
    return forkMessageWordsFor('codex', body)
      .blocks.map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
  }

  items.set(item, { title: 'Run $greet": now' }, byBot)
  // The comment repeats Orca's own line about the item; it is still the owner's.
  const theirs = await codexReads('use $wrapup\n- item 1 "Run $greet": now": see')
  expect(theirs).toContain('Subject: Your owner commented (item 1 "Run \\u0024greet": now")\n')
  expect(theirs).toContain('Your owner changed item 1 "Run \\u0024greet": now":\n')
  expect(theirs).toContain('\n- item 1 "Run \\u0024greet": now": commented (event ')
  expect(theirs).toContain('\nuse $wrapup\n- item 1 "Run $greet": now": see\n')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no screen lets the owner name an item yet; the store keeps any actor it is given.
  items.set(item, { title: 'Sign with $seal' }, { kind: 'owner', window: true } as never)
  const owners = await codexReads('use $wrapup')
  expect(owners.match(/"Sign with \$seal"/g)).toHaveLength(3)
  expect(owners).not.toContain('u0024')
})
