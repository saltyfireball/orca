// BAD-2155: a reply typed to an approval's own message refuses it. Through the real TelegramRouter,
// TelegramBridge, seam and answerChatPrompt: Claude hears the words with the refusal, Codex is refused
// and the words go on as the next message; only someone the buttons take can do it; any other message
// refuses nothing. LarkRouter's cards and answerLarkByTyping keep the same rules.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalApprovalItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { BotSchema, type Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { ForkBotApprovers } from '#shared/fork/bot-approvers'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { ClaudePendingPrompt } from '../../claude/structured/permissions/claude-prompt-registry'
import { claudeApprovalItem } from '../../claude/structured/journal/claude-structured-prompt-items'
import { codexApprovalItem } from '../../codex/structured/prompts/codex-structured-prompt-items'
import {
  chatPaneKey,
  type ConversationChat
} from '../../external-conversations/external-conversation-chat'
import { pendingChatPrompt } from '../../external-conversations/external-conversation-chat-prompts'
import { DeliveryReceipts } from '../../external-conversations/external-conversation-delivery-receipts'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-link-index'
import { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { quietSeamDeps } from '../../external-conversations/external-conversation-seam-deps.test-fixture'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import type { LarkAppCredential } from '../../lark/lark-credential-store'
import type { LarkRestClient } from '../../lark/lark-rest-client'
import { larkConversationExternalId, LarkRouter } from '../../lark/lark-router'
import type { LarkRoutedMessage } from '../../lark/lark-router-types'
import { LarkStateStore } from '../../lark/lark-state-store'
import { postLarkPromptCard } from '../../lark/lark-prompt-delivery'
import { answerLarkByTyping } from '../../lark/lark-typed-answer'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { FakeTelegramServer } from '../../telegram/__tests__/fake-telegram-server'
import type { TelegramMessage } from '../../telegram/telegram-api-types'
import { TelegramBotApiClient } from '../../telegram/telegram-bot-api'
import { TelegramBridge } from '../../telegram/telegram-bridge'
import type { TelegramBotCredential } from '../../telegram/telegram-credential-store'
import { TelegramRecentContext } from '../../telegram/telegram-recent-context'
import { TelegramRouter } from '../../telegram/telegram-router'
import { TelegramStateStore } from '../../telegram/telegram-state-store'
import { FORK_REFUSE_HINT } from './typed-refusal'

const SESSION_ID = 'refusal-chat-1'
const FOLDER_ID = 'refusal-home-1'
const WORDS = 'Use the staging database instead'

const claudeBody = () =>
  claudeApprovalItem({
    requestId: 'r1',
    promptKey: 'k1',
    toolUseId: 't1',
    toolName: 'Bash',
    kind: 'approval',
    input: { command: 'drop table seeds' },
    suggestions: [],
    questionIds: [],
    settle: () => {}
  } satisfies ClaudePendingPrompt)
const codexBody = () =>
  codexApprovalItem({
    method: 'item/commandExecution/requestApproval',
    params: { command: 'drop table seeds' },
    detail: null
  })

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

/** The real seam over a chat that holds one pending approval and records what answers it. */
function chatWith(key: ConversationKey, body: AgentJournalApprovalItem) {
  const db = new OrchestrationDb(':memory:')
  const item: AgentJournalRenderItem = {
    itemId: 'approval-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body
  }
  let open = [item]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a link with only what the answer path reads
  const link = {
    ...key,
    sessionId: SESSION_ID,
    agent: 'claude',
    paneKey: chatPaneKey(SESSION_ID),
    bot: { kind: 'bot', botId: 'bot-scout' },
    place: 'chat',
    createdAt: 100
  } as unknown as ExternalConversationLink
  const folder = { id: FOLDER_ID, externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
    updateFolderWorkspace: () => {}
  }
  const heard: { optionId?: string; feedback?: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only what the answer path calls.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    publishedWork: () => ({ working: true, activeTurnOpener: null, actionablePrompts: open }),
    currentWork: async () => ({ actionablePrompts: () => open }),
    mutations: {
      respondToPrompt: async (
        _caller: unknown,
        input: { optionId?: string; feedback?: string }
      ) => {
        const { optionId, feedback } = input
        heard.push({ optionId, ...(feedback === undefined ? {} : { feedback }) })
        open = []
        return { ok: true as const, value: {} }
      }
    },
    subscribeTurnCompletions: () => () => {},
    journalReads: async () => ({ item: async () => null })
  } as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({
        worktreeId: folderWorkspaceKey(FOLDER_ID),
        sessionId: SESSION_ID,
        agent: 'claude'
      }),
      workLinks: async () => []
    }
  }
  const seam = new ExternalConversationSeam(
    quietSeamDeps({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      promptsAudience: () => true
    })
  )
  cleanups.push(() => {
    seam.dispose('connectors_disabled')
    db.close()
  })
  const prompt = { ...pendingChatPrompt(chat, link)!, raisedBy: 'conversation' as const }
  return { seam, host, heard, prompt }
}

const TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const NOW = 1_700_000_100_000
const OWNER = 500001
const MEMBER = 600001
const CRED: TelegramBotCredential = {
  telegramBotId: '100001001',
  botToken: TOKEN,
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: String(OWNER),
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

function telegramBot(forkApprovers?: ForkBotApprovers): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [
      { id: String(MEMBER), name: 'Sam Rivera', source: 'telegram', workspaceId: '100001001' }
    ],
    slack: null,
    linear: null,
    github: null,
    ...(forkApprovers ? { forkApprovers } : {}),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

async function telegram(
  body: AgentJournalApprovalItem,
  from: number = OWNER,
  forkApprovers?: ForkBotApprovers
) {
  const externalId = `telegram:100001001:${from}:dm`
  const chat = chatWith({ source: 'telegram', externalId }, body)
  const fake = new FakeTelegramServer()
  const baseUrl = await fake.start()
  cleanups.push(() => fake.close())
  fake.registerBot(TOKEN, { id: 100001001, is_bot: true, first_name: 'Scout' })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-refusal-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
  const sendMessage = vi.spyOn(client, 'sendMessage')
  const shown = vi.spyOn(chat.seam, 'promptShown')
  const bot = telegramBot(forkApprovers)
  const listeners: ConversationWatchListener[] = []
  vi.spyOn(chat.seam, 'watch').mockImplementation((_host, callback) => {
    listeners.push(callback)
    return () => {}
  })
  const bridge = new TelegramBridge({
    seam: () => chat.seam,
    host: () => chat.host,
    stateStore,
    getClient: () => client,
    listConnectedBotIds: () => ['100001001'],
    getBotForTelegramId: () => bot,
    now: () => NOW
  })
  const router = new TelegramRouter({
    stateStore,
    recentContext: new TelegramRecentContext(),
    getBot: () => bot,
    answeredByTyping: (routed) => bridge.answeredByTyping(routed),
    now: () => NOW
  })
  bridge.startWatching()
  cleanups.push(() => bridge.stopWatching())
  listeners[0]!({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1',
    prompt: chat.prompt
  })
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
  const card = await sendMessage.mock.results[0]!.value
  await vi.waitFor(() => expect(shown).toHaveBeenCalled())
  let updateId = 900
  /** The message as the router hands it to the chat, or null when it needs nothing more. */
  const say = async (text: string, more: Partial<TelegramMessage> = {}): Promise<string | null> => {
    const id = ++updateId
    const routed = await router.routeUpdate(CRED, {
      update_id: id,
      message: {
        message_id: card.message_id + id,
        date: NOW / 1000,
        chat: { id: from, type: 'private' },
        from: { id: from, is_bot: false, first_name: 'Maya' },
        text,
        ...more
      }
    })
    return routed.kind === 'message' ? routed.text : null
  }
  const toCard = {
    reply_to_message: {
      message_id: card.message_id,
      date: NOW / 1000,
      chat: { id: from, type: 'private' as const }
    }
  }
  const edits = () =>
    fake.recordedCalls
      .filter((call) => call.method === 'editMessageText')
      .map((call) => String(call.body.text))
  return { ...chat, say, toCard, edits, cardText: String(sendMessage.mock.calls[0]![0].text) }
}

describe('a reply to an approval in Telegram (BAD-2155)', () => {
  it('refuses a Claude call with the words, and starts no message of its own', async () => {
    const h = await telegram(claudeBody())
    expect(h.cardText).toContain(FORK_REFUSE_HINT)
    expect(await h.say(WORDS, h.toCard)).toBeNull()
    expect(h.heard).toEqual([{ optionId: 'deny', feedback: WORDS }])
    expect(h.edits()).toEqual([expect.stringContaining('Answered here')])
    // Closed now: a second reply is a message like any other.
    expect(await h.say('and thanks', h.toCard)).toBe('and thanks')
    expect(h.heard).toHaveLength(1)
  })

  it('refuses a Codex call, then hands the words on as the next message', async () => {
    const h = await telegram(codexBody())
    expect(await h.say(WORDS, h.toCard)).toBe(WORDS)
    expect(h.heard).toEqual([{ optionId: 'decline' }])
  })

  it('refuses nothing for a message that is no reply to it', async () => {
    const h = await telegram(claudeBody())
    expect(await h.say(WORDS)).toBe(WORDS)
    const other = { reply_to_message: { ...h.toCard.reply_to_message, message_id: 7 } }
    expect(await h.say(WORDS, other)).toBe(WORDS)
    expect(h.heard).toEqual([])
    expect(h.edits()).toEqual([])
  })

  it("follows the button's rule for a person who is not the owner", async () => {
    const owners = await telegram(claudeBody(), MEMBER)
    expect(await owners.say(WORDS, owners.toCard)).toBe(WORDS)
    expect(owners.heard).toEqual([])
    const askers = await telegram(claudeBody(), MEMBER, 'askers')
    expect(await askers.say(WORDS, askers.toCard)).toBeNull()
    expect(askers.heard).toEqual([{ optionId: 'deny', feedback: WORDS }])
  })
})

const APP = 'cli_a1b2c3d4e5f60001'
const LARK_OWNER = 'ou_owner_ada'
const LARK_MEMBER = 'ou_member_sam'
const app: LarkAppCredential = {
  appId: APP,
  appSecret: 'sec_test',
  region: 'feishu',
  botId: 'bot-scout',
  ownerOpenId: LARK_OWNER,
  botOpenId: 'ou_bot_scout',
  botName: 'Scout',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

async function lark(body: AgentJournalApprovalItem, containerId: string, cardId: string) {
  const externalId = larkConversationExternalId(APP, containerId)
  const chat = chatWith({ source: 'lark', externalId }, body)
  const stateStore = new LarkStateStore(':memory:')
  cleanups.push(() => stateStore.close())
  const bot = makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    members: [{ id: LARK_MEMBER, name: 'Sam', source: 'lark', workspaceId: APP }]
  })
  const router = new LarkRouter({
    stateStore,
    getApp: () => app,
    getBot: () => bot,
    onAuthorizedMessage: async () => {},
    sendNotice: async () => {},
    sendNote: async () => {},
    onPromptAnswer: async () => true,
    onStopRequested: async () => true
  })
  const cards: string[] = []
  const send = async ({ content }: { content: Record<string, unknown> }) => {
    cards.push(JSON.stringify(content))
    return { messageId: cardId, createTime: '1000' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card path only sends, replies and patches
  const client = {
    sendMessage: send,
    replyMessage: send,
    patchCardMessage: async () => {}
  } as unknown as LarkRestClient
  const target = { appId: APP, botName: 'Scout', chatId: 'oc_1', isGroup: false }
  await router.promptCards.handle(
    {
      kind: 'prompt',
      conversation: { source: 'lark', externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: chat.prompt
    },
    {
      post: () => postLarkPromptCard(client, target, externalId, chat.prompt, new Set()),
      retire: async () => {}
    }
  )
  let messages = 0
  /** Whether the message needs nothing more; false sends it on to the chat. */
  const say = (
    event: { threadId?: string; rootId?: string; parentId?: string },
    from = LARK_OWNER
  ): Promise<boolean> => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a routed message with what the typed answer reads
    const routed = {
      app,
      bot,
      text: WORDS,
      role: from === LARK_OWNER ? 'owner' : 'member',
      isGroup: false,
      teammateContext: [],
      event: {
        appId: APP,
        messageId: `om_said_${++messages}`,
        chatId: 'oc_1',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: WORDS }),
        senderOpenId: from,
        senderType: 'user',
        mentions: [],
        createTime: '2000',
        ...event
      }
    } as LarkRoutedMessage
    return answerLarkByTyping({
      routed,
      client,
      seam: chat.seam,
      host: chat.host,
      router,
      onAnswered: () => {}
    })
  }
  return { heard: chat.heard, cards, say }
}

describe('a reply to an approval in Feishu or Lark (BAD-2155)', () => {
  it('refuses with the words for Claude, and passes them on for Codex', async () => {
    const claude = await lark(claudeBody(), 'oc_1', 'om_card')
    expect(claude.cards[0]).toContain(FORK_REFUSE_HINT)
    expect(await claude.say({ parentId: 'om_card', rootId: 'om_card' })).toBe(true)
    expect(claude.heard).toEqual([{ optionId: 'deny', feedback: WORDS }])
    const codex = await lark(codexBody(), 'oc_1', 'om_card')
    expect(await codex.say({ parentId: 'om_card', rootId: 'om_card' })).toBe(false)
    expect(codex.heard).toEqual([{ optionId: 'decline' }])
  })

  it('refuses nothing for a plain message, or from a person its buttons refuse', async () => {
    const h = await lark(claudeBody(), 'oc_1', 'om_card')
    expect(await h.say({})).toBe(false)
    expect(await h.say({ parentId: 'om_other' })).toBe(false)
    expect(await h.say({ parentId: 'om_card' }, LARK_MEMBER)).toBe(false)
    expect(h.heard).toEqual([])
  })

  it('takes no plain topic message for a reply when the card opened the topic', async () => {
    const h = await lark(claudeBody(), 'omt_1', 'om_card')
    const plain = { threadId: 'omt_1', rootId: 'om_card', parentId: 'om_card' }
    expect(await h.say(plain)).toBe(false)
    expect(h.heard).toEqual([])
  })
})

it('a cloud app, which names no sender, still cannot answer an approval with text (BAD-2155)', async () => {
  const key = { source: 'slack' as const, externalId: 'T0001:C0001:1700000000.000100' }
  const { seam, host, heard, prompt } = chatWith(key, claudeBody())
  expect(prompt).not.toHaveProperty('forkRefuse')
  expect(await seam.answer(host, key, 'approval-1', { text: WORDS })).toEqual({
    outcome: 'refused',
    reason: 'option_not_offered'
  })
  expect(heard).toEqual([])
})
