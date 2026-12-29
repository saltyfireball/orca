// BAD-1545: a hard-gate answer relayed for the owner takes only a message the owner typed, read by
// the host. `fork.botItems.relayAnswer` and `.ownerAnswer` through the real RPC dispatcher, bot
// items host and owner token, and the relaying bot's own chat on a real chat host and journal; the
// `orchestration.reply` gate (`forkRelayedReplyGate`) over the same chat.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => paths.userData
}))

// BAD-1647: a held claim write stands for a crash before it lands; null lets it through.
const held = vi.hoisted(() => ({ write: null as Promise<void> | null, writes: 0 }))
vi.mock(import('../secure-write/fork-secure-write'), async (real) => {
  const actual = await real()
  return {
    ...actual,
    writeForkSecureFile: async (...args: Parameters<typeof actual.writeForkSecureFile>) => {
      held.writes += 1
      await held.write
      return actual.writeForkSecureFile(...args)
    }
  }
})

import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { BotItemsHost, type BotItemsHostDeps } from '../../bots/items/bot-items-runtime'
import { BotsDbWorkerClient } from '../../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores } from '../../bots/db-worker/bots-db-worker-entry'
import { inProcessBotsDbWorker } from '../../bots/db-worker/bots-db-worker.test-fixture'
import { BOT_ITEMS_METHODS } from '../../runtime/rpc/methods/bots/items/bots-items'
import { forkOwnerTokenMethods } from '../../runtime/rpc/methods/fork/fork-owner-token'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { toSqliteUtcTimestamp } from '../../runtime/orchestration/db/utc-timestamp'
import { readChatJournalTail } from '../chat-journal-tail'
import { OwnerTokenStore } from './owner-token-store'
import { forkRelayedReplyGate } from './relayed-reply-gate'
import { ownerWordsRefusal } from './owner-quote-check'
import { OWNER_QUOTE_USES_FILE, resetOwnerQuoteUsesForTests } from './owner-quote-uses'
import { relayedAnswerText } from '../../../shared/fork/owner-relay'
import { FORK_FLEET_HANDLERS } from '../../../cli/fork/fleet-handlers'
import { FORK_BOT_ITEM_ANSWER_HANDLERS } from '../../../cli/fork/bot-item-answer'
import { FORK_CHAT_HANDOFF_HANDLERS } from '../../../cli/fork/chat-handoff-handlers'
import { FORK_CHAT_HANDOFF_METHODS } from '../../runtime/rpc/methods/fork/fork-chat-handoff'
import { withFlatParts } from '../flat-runtime.test-fixture'
import type { ChatHistoryResult } from '../../../shared/fork/chat-handoff-wire'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'

const CHAT = testOrcaSessionId('00000000-0000-4000-8000-00000000a5a5')
const CONCIERGE_HOME = 'concierge-home'
const bots = [
  makeTestBot({ id: 'ranger', name: 'Ranger', folderWorkspaceId: 'ranger-home' }),
  makeTestBot({ id: 'concierge', name: 'Concierge', folderWorkspaceId: CONCIERGE_HOME })
]

let rig: QueuedMessageTestRig | undefined
let items: BotItemsHost | undefined

beforeEach(() => {
  Object.assign(held, { write: null, writes: 0 })
  resetOwnerQuoteUsesForTests()
  paths.userData = mkdtempSync(join(tmpdir(), 'owner-quote-'))
  // One clock for the chat host and the items store, so "newer than the ask" is read on one line.
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
})

afterEach(async () => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  items?.dispose()
  items = undefined
  closeBotsDbStores()
  rmSync(paths.userData, { recursive: true, force: true })
})

const tick = () => vi.setSystemTime(Date.now() + 1000)

async function start() {
  rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    now: () => Date.now(),
    location: { ...HOST_TEST_LOCATION, workspaceId: folderWorkspaceKey(CONCIERGE_HOME) }
  })
  setStructuredAgentSessionHost(rig.host)
  const deps = {
    workRuntime: {
      getOrchestrationDb: () => ({
        db: { prepare: () => ({ get: () => undefined }) },
        getMessageById: () => undefined,
        getDispatchContextById: () => undefined
      })
    },
    db: new BotsDbWorkerClient(inProcessBotsDbWorker().factory),
    bots: () => bots,
    githubCache: () => ({ pr: {}, issue: {} }),
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id: string) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: () => {},
    sendMail: async () => true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host reads only these fields.
  items = new BotItemsHost(deps as unknown as BotItemsHostDeps)
  const tokens = new OwnerTokenStore(paths.userData)
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only bots and botItems.
    runtime: withFlatParts({
      getRuntimeId: () => 'local',
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => bots },
      botItems: items,
      ensureStructuredAgentSessionHost: async () => {}
    }) as unknown as OrcaRuntimeService,
    methods: [
      ...BOT_ITEMS_METHODS,
      ...forkOwnerTokenMethods(() => tokens),
      ...FORK_CHAT_HANDOFF_METHODS
    ]
  })
  return { dispatcher, token: (await tokens.mint()).token, items }
}

/** A message in Concierge's chat; returns its row id. */
async function chatMessage(
  text: string,
  how: Parameters<QueuedMessageTestRig['send']>[2]
): Promise<string> {
  const current = rig!
  await current.send(text, undefined, how).result
  let id = ''
  await vi.waitFor(async () => {
    const tail = await readChatJournalTail(current.host, CHAT)
    const row = tail.items.findLast(
      (item) =>
        item.body.kind === 'message' &&
        item.body.role === 'user' &&
        item.body.blocks.some((block) => block.type === 'text' && block.text === text)
    )
    expect(row).toBeDefined()
    id = row!.itemId
  })
  // End the turn it started, so the next message runs as its own turn, not a queued card.
  await current.stop()
  tick()
  return id
}

/** The item's number, as `orca fleet waiting` prints it. */
async function numberOf(host: BotItemsHost, uid: string): Promise<string> {
  return String((await host.store().get(uid))!.number)
}

async function call(dispatcher: RpcDispatcher, method: string, params: unknown) {
  const response = await dispatcher.dispatch({ id: '1', authToken: 'tok', method, params })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result as Record<string, unknown>
}

it("posts a hard-gate answer only with a message the owner typed in the relaying bot's chat", async () => {
  const { dispatcher, token, items: host } = await start()
  const early = await chatMessage('Yes, delete them', { typedBy: { by: 'host' } })
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const item = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Clean up the bucket',
      status: 'working',
      links: []
    },
    actor
  )
  await host
    .store()
    .set(item.uid, { status: 'needs_you', comment: 'Delete the old backups?' }, actor)
  tick()
  const number = await numberOf(host, item.uid)
  const owner = await chatMessage('Yes, delete them all', { typedBy: { by: 'host' } })
  const agent = await chatMessage('Yes, delete them too', {
    from: { kind: 'agent', senders: [], orchestration: null }
  })
  const untyped = await chatMessage('Yes, delete them now', {})
  const relay = (extra: Record<string, unknown>, text = 'Yes, delete them') =>
    call(dispatcher, 'fork.botItems.relayAnswer', {
      ownerToken: token,
      item: number,
      text,
      relayedBy: 'Concierge',
      botId: 'ranger',
      ...extra
    })

  // The flag alone passes nothing.
  await expect(relay({})).rejects.toThrow(/hard gate \(delete\).*--owner-message/)
  await expect(relay({ ownerQuote: true })).rejects.toThrow(/hard gate \(delete\)/)
  // Not the owner's words: another agent's message, one with no typist, the bot's own chat
  // claimed by another bot, an owner message older than the ask, words not in the message.
  await expect(relay({ ownerMessage: { session: CHAT, id: agent } })).rejects.toThrow(
    /not typed by the owner/
  )
  await expect(relay({ ownerMessage: { session: CHAT, id: untyped } })).rejects.toThrow(
    /not typed by the owner/
  )
  await expect(relay({ ownerMessage: { session: CHAT, id: early } })).rejects.toThrow(
    /older than the ask/
  )
  await expect(
    relay({ ownerMessage: { session: CHAT, id: owner } }, 'Yes, wipe the whole bucket')
  ).rejects.toThrow(/not in the owner's message/)
  await expect(
    relay({ ownerMessage: { session: CHAT, id: owner }, relayedBy: 'Ranger' })
  ).rejects.toThrow(/not the relaying bot's/)
  await expect(
    relay({
      ownerMessage: {
        session: testOrcaSessionId('00000000-0000-4000-8000-0000000000ff'),
        id: owner
      }
    })
  ).rejects.toThrow(/No chat .* on this computer/)
  expect((await host.store().get(item.uid))?.status).toBe('needs_you')

  const answered = await relay({ ownerMessage: { session: CHAT, id: owner } })
  expect(answered).toMatchObject({
    hardGates: ['delete'],
    quoted: true,
    quote: { session: CHAT, id: owner, words: 'Yes, delete them all' },
    item: { status: 'working' }
  })
  const comment = (await host.events(item.uid, 0, 50)).findLast(
    (event) => event.kind === 'commented' && event.actor.kind === 'owner'
  )
  expect(comment?.data.text).toBe(
    `> Yes, delete them\n\n_Relayed from the owner by Concierge: the owner's own words, quoted from message ${owner} in chat ${CHAT}._`
  )
})

it('gates the answer text too, and holds the owner token answer to the same rule', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const item = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Pick a theme',
      status: 'working',
      links: []
    },
    actor
  )
  await host.store().set(item.uid, { status: 'needs_you', comment: 'Light or dark?' }, actor)
  const number = await numberOf(host, item.uid)
  await expect(
    call(dispatcher, 'fork.botItems.ownerAnswer', {
      ownerToken: token,
      item: number,
      text: 'Dark, and delete the old theme files',
      ownerQuote: true
    })
  ).rejects.toThrow(/hard gate \(delete\)/)
  expect(
    await call(dispatcher, 'fork.botItems.relayAnswer', {
      ownerToken: token,
      item: number,
      text: 'Dark',
      relayedBy: 'Concierge'
    })
  ).toMatchObject({ hardGates: [], quoted: false })
})

it('gates a relayed reply to a hard-gate message in the host, naming the owner message', async () => {
  await start()
  const askedAt = Date.now() - 2000
  const owner = await chatMessage('Yes, force push it', { typedBy: { by: 'host' } })
  const original = {
    id: 'msg_cleanup',
    subject: 'Question',
    body: 'Force push the rebased branch?',
    created_at: toSqliteUtcTimestamp(askedAt)
  }
  const reply = (quote?: { session: string; id: string }) =>
    relayedAnswerText({
      text: 'Yes, force push it',
      relayedBy: 'Concierge',
      quoted: true,
      ...(quote ? { quote } : {})
    })
  await expect(forkRelayedReplyGate({ list: () => bots }, reply(), original)).rejects.toThrow(
    /hard gate \(force-push\)/
  )
  await expect(
    forkRelayedReplyGate({ list: () => bots }, reply({ session: CHAT, id: owner }), original)
  ).resolves.toBeUndefined()
  // A reply that does not say it relays the owner is the coordinator's own, as upstream.
  await expect(
    forkRelayedReplyGate({ list: () => bots }, 'Yes, force push it', original)
  ).resolves.toBeUndefined()
})

it('takes an answer the owner really wrote through orca fleet answer, by the id orca chat history gives, and refuses words an agent pasted', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const item = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Clean up the bucket',
      status: 'working',
      links: []
    },
    actor
  )
  await host
    .store()
    .set(item.uid, { status: 'needs_you', comment: 'Delete the old backups?' }, actor)
  tick()
  const number = await numberOf(host, item.uid)
  const words = 'Yes, delete the old backups'
  // The owner's words pasted in by another agent, or typed by an agent's CLI: not the owner's.
  await chatMessage(`The owner said: "${words}"`, {
    from: { kind: 'agent', senders: [], orchestration: null }
  })
  await chatMessage(`${words}, per the owner`, { typedBy: { by: 'agent' } })
  await chatMessage(`${words}. Keep this month's.`, { typedBy: { by: 'host' } })
  // BAD-1554: the bot learns each row id, and who typed it, from orca chat history --json.
  const cliClient = (printed: string[]) => {
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    return {
      userDataPath: paths.userData,
      isRemote: false,
      call: async (method: string, params?: unknown) => {
        if (method === 'bots.roster') {
          const roster = [
            { id: 'concierge', name: 'Concierge', agent: 'claude', paused: false, linked: [] },
            { id: 'ranger', name: 'Ranger', agent: 'claude', paused: false, linked: [] }
          ]
          return { id: '1', ok: true, result: { bots: roster }, _meta: { runtimeId: 't' } }
        }
        const response = await dispatcher.dispatch({ id: '1', authToken: 'tok', method, params })
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        return response
      }
    }
  }
  const historyPrinted: string[] = []
  await FORK_CHAT_HANDOFF_HANDLERS['chat history']!({
    flags: new Map<string, string | boolean>([['id', CHAT]]),
    cwd: paths.userData,
    json: true,
    client: cliClient(historyPrinted)
  } as unknown as HandlerContext)
  const history = (JSON.parse(historyPrinted.at(-1)!) as { result: ChatHistoryResult }).result
  const idOf = (by: string, start: string): string => {
    const entry = history.entries.find((e) => e.by === by && e.text.startsWith(start))
    expect(entry?.id).toEqual(expect.any(String))
    return entry!.id!
  }
  const pasted = idOf('relayed', 'The owner said')
  const agentTyped = idOf('agent', words)
  const owner = idOf('owner', words)
  expect(history.entries.filter((e) => e.by === 'owner')).toHaveLength(1)
  const tokenFile = join(paths.userData, 'owner-token')
  writeFileSync(tokenFile, token)
  chmodSync(tokenFile, 0o600)
  const fleetAnswer = async (ownerMessage: string): Promise<Record<string, unknown>> => {
    const printed: string[] = []
    const ctx = {
      flags: new Map<string, string | boolean>([
        ['item', number],
        ['bot', 'Ranger'],
        ['text', words],
        ['relayed-by', 'Concierge'],
        ['owner-token-file', tokenFile],
        ['owner-message', ownerMessage],
        ['owner-chat', CHAT],
        ['owner-quote', true]
      ]),
      cwd: paths.userData,
      json: true,
      client: cliClient(printed)
    } as unknown as HandlerContext
    await FORK_FLEET_HANDLERS['fleet answer']!(ctx)
    return JSON.parse(printed.at(-1)!).result
  }

  await expect(fleetAnswer(pasted)).rejects.toThrow(/not typed by the owner/)
  await expect(fleetAnswer(agentTyped)).rejects.toThrow(/not typed by the owner/)
  expect((await host.store().get(item.uid))?.status).toBe('needs_you')
  expect(await fleetAnswer(owner)).toMatchObject({
    kind: 'item',
    hardGates: ['delete'],
    quoted: true,
    quote: { session: CHAT, id: owner, words: `${words}. Keep this month's.` },
    item: { status: 'working', owner: 'Ranger' }
  })
})

// BAD-1583: the answer's words on word boundaries, and a short answer only from a short message or
// one naming the ask.
it('matches the owner message by whole words, and a short answer only from a short message or one naming the ask', () => {
  expect(ownerWordsRefusal('I checked it yesterday', 'yes')).toBe('missing')
  expect(ownerWordsRefusal('My eyes are tired', 'yes')).toBe('missing')
  expect(ownerWordsRefusal('Read the book, it is good', 'ok')).toBe('missing')
  expect(ownerWordsRefusal('Read the book, it is good', 'go')).toBe('missing')
  expect(ownerWordsRefusal('Yes!', 'yes')).toBeNull()
  expect(ownerWordsRefusal('Yes, delete them all', 'Yes, delete them')).toBeNull()
  expect(ownerWordsRefusal('Delete them yes', 'yes delete')).toBe('missing')
  const long =
    'Yes I saw the report this morning, and the dashboard numbers look right to me on a second look'
  expect(ownerWordsRefusal(long, 'yes')).toBe('long')
  expect(ownerWordsRefusal(`${long} on #12`, 'yes', { item: 12 })).toBeNull()
  expect(ownerWordsRefusal(`${long} on item 12`, 'yes', { item: 12 })).toBeNull()
  expect(ownerWordsRefusal(`${long} on #123`, 'yes', { item: 12 })).toBe('long')
  expect(ownerWordsRefusal(`${long} on 12 files`, 'yes', { item: 12 })).toBe('long')
  expect(ownerWordsRefusal(`${long} (msg_cleanup)`, 'yes', { ids: ['msg_cleanup'] })).toBeNull()
  // A full sentence copied unchanged passes however long the message is.
  expect(
    ownerWordsRefusal(`${long}. Delete the old backups from last spring.`, 'Delete the old backups')
  ).toBeNull()
})

it('refuses a yes lifted from yesterday, and a short yes from a long message that names nothing, through relayAnswer', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const item = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Clean up the bucket',
      status: 'working',
      links: []
    },
    actor
  )
  await host
    .store()
    .set(item.uid, { status: 'needs_you', comment: 'Delete the old backups?' }, actor)
  tick()
  const number = await numberOf(host, item.uid)
  const yesterday = await chatMessage('I looked at the logs yesterday and they seemed fine', {
    typedBy: { by: 'host' }
  })
  const long = await chatMessage(
    'Yes the new color scheme looks right to me, ship that one to the staging site this afternoon',
    { typedBy: { by: 'host' } }
  )
  const named = await chatMessage(
    `Yes for #${number}, the backups are safe to remove since the new snapshots are working fine now`,
    { typedBy: { by: 'host' } }
  )
  const relay = (id: string) =>
    call(dispatcher, 'fork.botItems.relayAnswer', {
      ownerToken: token,
      item: number,
      text: 'yes',
      relayedBy: 'Concierge',
      botId: 'ranger',
      ownerMessage: { session: CHAT, id }
    })
  await expect(relay(yesterday)).rejects.toThrow(/not in the owner's message .* as whole words/)
  await expect(relay(long)).rejects.toThrow(/longer than 12 words and does not name item #/)
  expect((await host.store().get(item.uid))?.status).toBe('needs_you')
  expect(await relay(named)).toMatchObject({ hardGates: ['delete'], quoted: true })
})

it('stores a plain owner-token comment on a hard-gated item and leaves the ask open', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const item = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Clean up the bucket',
      status: 'working',
      links: []
    },
    actor
  )
  await host
    .store()
    .set(item.uid, { status: 'needs_you', comment: 'Delete the old backups?' }, actor)
  const number = await numberOf(host, item.uid)
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(line)
  })
  const tokenFile = join(paths.userData, 'owner-token')
  writeFileSync(tokenFile, token)
  chmodSync(tokenFile, 0o600)
  await FORK_BOT_ITEM_ANSWER_HANDLERS['bot item answer']!({
    flags: new Map<string, string | boolean>([
      ['id', number],
      ['text', 'yes go ahead'],
      ['plain', true],
      ['owner-token-file', tokenFile]
    ]),
    cwd: paths.userData,
    json: false,
    client: {
      call: async (method: string, params?: unknown) => {
        const response = await dispatcher.dispatch({ id: '1', authToken: 'tok', method, params })
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        return response
      }
    }
  } as unknown as HandlerContext)
  expect(printed.at(-1)).toMatch(/needs you now\. A plain comment: .*\(delete\) is still open/)
  expect((await host.store().get(item.uid))?.status).toBe('needs_you')
  const comment = (await host.events(item.uid, 0, 50)).findLast(
    (event) => event.kind === 'commented' && event.actor.kind === 'owner'
  )
  expect(comment?.data.plain).toBe(true)
  expect(comment?.data.text).toMatch(/^yes go ahead\n[\s\S]*still open for the owner to answer\._$/)
  // An ungated item takes a plain comment as before.
  const other = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Pick a theme',
      status: 'working',
      links: []
    },
    actor
  )
  await host.store().set(other.uid, { status: 'needs_you', comment: 'Light or dark?' }, actor)
  const plain = await call(dispatcher, 'fork.botItems.ownerAnswer', {
    ownerToken: token,
    item: await numberOf(host, other.uid),
    text: 'Still thinking',
    plain: true
  })
  expect(plain.heldAsk).toBeUndefined()
})

// BAD-1587: the owner's message is read by its id, however many rows followed it.
it('finds the owner message by id beyond the newest page, and orca agent read gives each message its id', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const item = await host.store().add(
    {
      ownerBotId: 'ranger',
      chatId: 'ranger-chat',
      source: { kind: 'home' as const, title: 'Home Chat' },
      title: 'Clean up the bucket',
      status: 'working',
      links: []
    },
    actor
  )
  await host
    .store()
    .set(item.uid, { status: 'needs_you', comment: 'Delete the old backups?' }, actor)
  tick()
  const number = await numberOf(host, item.uid)
  const words = 'Yes, delete the old backups'
  const agentTyped = await chatMessage(words, { typedBy: { by: 'agent' } })
  const relayed = await chatMessage(words, {
    from: { kind: 'agent', senders: [], orchestration: null }
  })
  const owner = await chatMessage(words, { typedBy: { by: 'host' } })
  const read = await rig!.host.reads.agentReadPage(CHAT, 20)
  expect(read.entries.filter((e) => e.kind === 'message' && e.role === 'user')).toEqual(
    expect.arrayContaining([expect.objectContaining({ text: words, id: owner })])
  )
  // Push all three past the newest page of rows.
  const inTail = async () =>
    (await readChatJournalTail(rig!.host, CHAT)).items.some((row) => row.itemId === owner)
  for (let n = 0; (await inTail()) && n < 400; n++) {
    await rig!.send(`progress note ${n}`, undefined, {
      from: { kind: 'agent', senders: [], orchestration: null }
    }).result
    await rig!.stop()
  }
  expect(await inTail()).toBe(false)
  const relay = (id: string) =>
    call(dispatcher, 'fork.botItems.relayAnswer', {
      ownerToken: token,
      item: number,
      text: words,
      relayedBy: 'Concierge',
      botId: 'ranger',
      ownerMessage: { session: CHAT, id }
    })
  await expect(relay(agentTyped)).rejects.toThrow(/not typed by the owner/)
  await expect(relay(relayed)).rejects.toThrow(/not typed by the owner/)
  await expect(relay('orca:1800000000000-99999999999999999999999999999999')).rejects.toThrow(
    /No message .* in that chat\./
  )
  expect((await host.store().get(item.uid))?.status).toBe('needs_you')
  expect(await relay(owner)).toMatchObject({
    hardGates: ['delete'],
    quoted: true,
    quote: { id: owner, words }
  })
}, 120_000)

// BAD-1624: a run taken from beside a negation or a condition is not the owner's answer, and a bare
// number does not name an ask.
it('refuses a run lifted from a negated or conditioned sentence, and names an ask only in its written form', () => {
  expect(ownerWordsRefusal('do not delete it', 'delete it')).toBe('negated')
  expect(ownerWordsRefusal("Don't delete it", 'delete it')).toBe('negated')
  expect(ownerWordsRefusal('yes, after the backup finishes', 'yes')).toBe('conditioned')
  expect(ownerWordsRefusal('Delete it unless the copy failed', 'Delete it')).toBe('conditioned')
  // The whole message, or a whole sentence of it, is what the owner said.
  expect(ownerWordsRefusal('do not delete it', 'do not delete it')).toBeNull()
  expect(
    ownerWordsRefusal('yes, after the backup finishes', 'yes after the backup finishes')
  ).toBeNull()
  expect(ownerWordsRefusal('Not the logs. Yes, delete it.', 'Yes, delete it')).toBeNull()
  expect(ownerWordsRefusal('Yes, delete them all', 'Yes, delete them')).toBeNull()
  const long =
    'Yes I looked through the whole list this morning and the remaining rows all seem ready to go out'
  expect(ownerWordsRefusal(`${long} with 41 rows`, 'yes', { ids: ['41'] })).toBe('long')
  expect(ownerWordsRefusal(`${long} with 12 rows`, 'yes', { item: 12 })).toBe('long')
  expect(ownerWordsRefusal(`${long} for e41`, 'yes', { ids: ['e41'] })).toBeNull()
  expect(ownerWordsRefusal(`${long} for #12`, 'yes', { item: 12 })).toBeNull()
})

// BAD-1677: the owner's next sentence can take the answer back, a restricting or deferring word
// beside it narrows it, and a question is no answer.
it('refuses a run taken back by the next sentence, restricted by a word beside it, or asked as a question', () => {
  expect(ownerWordsRefusal('Delete it? No.', 'delete it')).toBe('question')
  expect(ownerWordsRefusal('Delete it. No.', 'delete it')).toBe('taken-back')
  expect(ownerWordsRefusal('Delete it. Actually wait.', 'delete it')).toBe('taken-back')
  expect(ownerWordsRefusal('Yes, delete it. Not the logs.', 'Yes, delete it')).toBe('taken-back')
  expect(ownerWordsRefusal('why would you delete it?', 'delete it')).toBe('question')
  expect(ownerWordsRefusal('delete it?', 'delete it')).toBe('question')
  expect(ownerWordsRefusal('yes but only on staging', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('yes, wait until the backup is done', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('yes, later', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('delete it first', 'delete it')).toBe('restricted')
  expect(ownerWordsRefusal('maybe delete it', 'delete it')).toBe('restricted')
  // The whole message, a plain yes, and an earlier sentence that the answer follows still pass.
  expect(ownerWordsRefusal('yes', 'yes')).toBeNull()
  expect(ownerWordsRefusal('Delete it', 'delete it')).toBeNull()
  expect(ownerWordsRefusal('Delete it.', 'delete it')).toBeNull()
  expect(ownerWordsRefusal('yes but only on staging', 'yes but only on staging')).toBeNull()
  expect(ownerWordsRefusal('Not the logs. Yes, delete it.', 'Yes, delete it')).toBeNull()
  expect(ownerWordsRefusal('Hmm, ok. Yes, delete it!', 'Yes, delete it')).toBeNull()
})

it('refuses delete it quoted from do not delete it, and lets one owner message release one hard-gated ask, through relayAnswer', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const ask = async (title: string) => {
    const item = await host.store().add(
      {
        ownerBotId: 'ranger',
        chatId: 'ranger-chat',
        source: { kind: 'home' as const, title: 'Home Chat' },
        title,
        status: 'working',
        links: []
      },
      actor
    )
    await host.store().set(item.uid, { status: 'needs_you', comment: 'Delete it?' }, actor)
    return item.uid
  }
  const first = await ask('Clean up the bucket')
  const second = await ask('Clean up the cache')
  tick()
  const relay = async (uid: string, id: string, text: string, questionId?: string) =>
    call(dispatcher, 'fork.botItems.relayAnswer', {
      ownerToken: token,
      item: await numberOf(host, uid),
      text,
      relayedBy: 'Concierge',
      botId: 'ranger',
      ownerMessage: { session: CHAT, id },
      ...(questionId !== undefined ? { questionId } : {})
    })
  const negated = await chatMessage('do not delete it', { typedBy: { by: 'host' } })
  const conditioned = await chatMessage('yes, after the backup finishes', {
    typedBy: { by: 'host' }
  })
  await expect(relay(first, negated, 'delete it')).rejects.toThrow(/beside a negation/)
  await expect(relay(first, conditioned, 'yes')).rejects.toThrow(/beside a condition/)
  // BAD-1677: the next sentence, a restricting word and a question each hold, and say which rule.
  const askedBack = await chatMessage('Delete it? No.', { typedBy: { by: 'host' } })
  const takenBack = await chatMessage('Delete it. No.', { typedBy: { by: 'host' } })
  const restricted = await chatMessage('yes but only on staging', { typedBy: { by: 'host' } })
  await expect(relay(first, askedBack, 'delete it')).rejects.toThrow(/are a question/)
  await expect(relay(first, takenBack, 'delete it')).rejects.toThrow(/takes them back/)
  await expect(relay(first, restricted, 'yes')).rejects.toThrow(/restricts or puts them off/)
  expect((await host.store().get(first))?.status).toBe('needs_you')

  const yes = await chatMessage('yes', { typedBy: { by: 'host' } })
  expect(await relay(first, yes, 'yes')).toMatchObject({
    quoted: true,
    item: { status: 'working' }
  })
  await expect(relay(second, yes, 'yes')).rejects.toThrow(
    /already released another hard-gated ask \(item #\d+ question e\d+\).*names item #\d+/
  )
  expect((await host.store().get(second))?.status).toBe('needs_you')
  // A bare question number inside a long message names nothing; the written item number does.
  const event = (await host.store().get(second))!.questionEvent!
  const long = await chatMessage(
    `yes, those ${event} rows and the rest of the cache files look stale to me, so clear them out today`,
    { typedBy: { by: 'host' } }
  )
  await expect(relay(second, long, 'yes', String(event))).rejects.toThrow(/does not name/)
  const named = await chatMessage(
    `yes for #${await numberOf(host, second)}, and yes for #${await numberOf(host, first)} as well`,
    { typedBy: { by: 'host' } }
  )
  expect(await relay(second, named, 'yes')).toMatchObject({ item: { status: 'working' } })
  // A new ask on the same item needs a newer message too.
  await host.store().set(second, { status: 'needs_you', comment: 'Delete the rest too?' }, actor)
  tick()
  await expect(relay(second, named, 'yes')).rejects.toThrow(/older than the ask/)
  const newer = await chatMessage('yes', { typedBy: { by: 'host' } })
  expect(await relay(second, newer, 'yes')).toMatchObject({ item: { status: 'working' } })
})

it('passes one owner message for one ask only once its claim is on disk, across a crash before the write lands', async () => {
  const { dispatcher, token, items: host } = await start()
  const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
  const ask = async (title: string) => {
    const item = await host.store().add(
      {
        ownerBotId: 'ranger',
        chatId: 'ranger-chat',
        source: { kind: 'home' as const, title: 'Home Chat' },
        title,
        status: 'working',
        links: []
      },
      actor
    )
    await host.store().set(item.uid, { status: 'needs_you', comment: 'Delete it?' }, actor)
    return item.uid
  }
  const first = await ask('Clean up the bucket')
  const second = await ask('Clean up the cache')
  tick()
  const yes = await chatMessage('yes', { typedBy: { by: 'host' } })
  const relay = async (uid: string) =>
    call(dispatcher, 'fork.botItems.relayAnswer', {
      ownerToken: token,
      item: await numberOf(host, uid),
      text: 'yes',
      relayedBy: 'Concierge',
      botId: 'ranger',
      ownerMessage: { session: CHAT, id: yes }
    })
  // The first answer's claim never lands (the app dies before the write): nothing was answered.
  let die = (_error: Error) => {}
  // Counted from here: start() minted the owner token through the same writer.
  held.writes = 0
  held.write = new Promise((_resolve, reject) => (die = reject))
  const lost = relay(first)
  const settled = { done: false }
  void lost.then(
    () => (settled.done = true),
    () => (settled.done = true)
  )
  try {
    // Why 10 s: the relay reads the owner's chat first, which a loaded test machine slows.
    await vi.waitFor(() => expect(held.writes).toBe(1), { timeout: 10_000 })
    // Two answers racing on one message: the second is refused before any write lands.
    await expect(relay(second)).rejects.toThrow(/already released another hard-gated ask/)
    expect(settled.done).toBe(false)
  } finally {
    // Never leave the held write (and the call waiting on it) open past this test.
    die(new Error('the app quit before the write'))
  }
  await expect(lost).rejects.toThrow(/the app quit before the write/)
  expect((await host.store().get(first))?.status).toBe('needs_you')

  // After the restart the message released nothing, so it releases one ask, once.
  held.write = null
  resetOwnerQuoteUsesForTests()
  expect(await relay(second)).toMatchObject({ item: { status: 'working' } })
  resetOwnerQuoteUsesForTests()
  await expect(relay(first)).rejects.toThrow(/already released another hard-gated ask/)
  expect((await host.store().get(first))?.status).toBe('needs_you')
})

// BAD-1679: a missing or unreadable record of used owner messages releases nothing it may have held.
// BAD-1729: nor does one rewritten without the key's signature.
it.each([
  ['removed', () => rmSync(join(paths.userData, OWNER_QUOTE_USES_FILE))],
  ['corrupt', () => writeFileSync(join(paths.userData, OWNER_QUOTE_USES_FILE), '{"uses": [')],
  // BAD-1729: valid JSON a script wrote, with no signature of the key.
  ['rewritten', () => writeFileSync(join(paths.userData, OWNER_QUOTE_USES_FILE), '{"uses": []}')]
])(
  'holds an owner message that released an ask once the record is %s, across restarts, and a fresh one still releases',
  async (_how, lose) => {
    const { dispatcher, token, items: host } = await start()
    const actor = { kind: 'bot' as const, botId: 'ranger', chatId: 'ranger-chat' }
    const ask = async (title: string) => {
      const item = await host.store().add(
        {
          ownerBotId: 'ranger',
          chatId: 'ranger-chat',
          source: { kind: 'home' as const, title: 'Home Chat' },
          title,
          status: 'working',
          links: []
        },
        actor
      )
      await host.store().set(item.uid, { status: 'needs_you', comment: 'Delete it?' }, actor)
      return item.uid
    }
    const first = await ask('Clean up the bucket')
    const second = await ask('Clean up the cache')
    const third = await ask('Clean up the logs')
    tick()
    const yes = await chatMessage('yes', { typedBy: { by: 'host' } })
    const relay = async (uid: string, id: string) =>
      call(dispatcher, 'fork.botItems.relayAnswer', {
        ownerToken: token,
        item: await numberOf(host, uid),
        text: 'yes',
        relayedBy: 'Concierge',
        botId: 'ranger',
        ownerMessage: { session: CHAT, id }
      })
    expect(await relay(first, yes)).toMatchObject({ item: { status: 'working' } })

    lose()
    tick()
    resetOwnerQuoteUsesForTests(Date.now())
    await expect(relay(second, yes)).rejects.toThrow(/found missing or unreadable/)
    expect((await host.store().get(second))?.status).toBe('needs_you')

    // A message newer than the loss releases its ask, and the record keeps the loss: after another
    // restart (as if the process started long ago) the old message is still held.
    const fresh = await chatMessage('yes', { typedBy: { by: 'host' } })
    expect(await relay(second, fresh)).toMatchObject({ item: { status: 'working' } })
    resetOwnerQuoteUsesForTests(0)
    await expect(relay(third, yes)).rejects.toThrow(/found missing or unreadable/)
    expect((await host.store().get(third))?.status).toBe('needs_you')
    const later = await chatMessage('yes', { typedBy: { by: 'host' } })
    expect(await relay(third, later)).toMatchObject({ item: { status: 'working' } })
  }
)
