// BAD-1868: through the real TelegramBridge, TelegramRouter and a fake Bot API server, a member's tap
// on an approval is refused with a short reason and the prompt stays open while only the owner
// approves; the owner approves; with everyone chosen the member approves; a member still answers
// a question.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../shared/bot-types'
import type { ForkBotApprovers } from '../../../shared/fork/bot-approvers'
import type { ConnectorPrompt } from '../../../shared/connectors/connector-cloud-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from '../../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../../telegram/telegram-bot-api'
import { TelegramBridge } from '../../telegram/telegram-bridge'
import type { TelegramBotCredential } from '../../telegram/telegram-credential-store'
import { TelegramRecentContext } from '../../telegram/telegram-recent-context'
import { TelegramRouter } from '../../telegram/telegram-router'
import { TelegramStateStore } from '../../telegram/telegram-state-store'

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
const servers: FakeTelegramServer[] = []
const dirs: string[] = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeBot(forkApprovers?: ForkBotApprovers): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [
      { id: String(MEMBER), name: 'Sam Rivera', source: 'telegram', workspaceId: '100001001' }
    ],
    slack: null,
    linear: null,
    github: null,
    telegramMirror: true,
    ...(forkApprovers ? { forkApprovers } : {}),
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function callbackData(markup: unknown): string {
  const keyboard = (markup as { inline_keyboard?: { callback_data?: string }[][] } | undefined)
    ?.inline_keyboard
  return keyboard?.[0]?.[0]?.callback_data ?? ''
}

async function harness(forkApprovers?: ForkBotApprovers) {
  const fake = new FakeTelegramServer()
  servers.push(fake)
  const baseUrl = await fake.start()
  fake.registerBot(TOKEN, {
    id: 100001001,
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_a8f29c10fe_bot'
  })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-approvers-'))
  dirs.push(dir)
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
  const bot = makeBot(forkApprovers)
  const router = new TelegramRouter({
    stateStore,
    recentContext: new TelegramRecentContext(),
    getBot: () => bot,
    now: () => NOW
  })
  let listener: ((event: ConversationEvent | ConversationSnapshot) => void) | null = null
  const answered = vi.fn(async () => ({ outcome: 'accepted' as const }))
  const seam: Pick<ExternalConversationSeam, 'watch' | 'answer'> = {
    watch: (_host, callback) => {
      listener = callback
      return () => {
        listener = null
      }
    },
    answer: answered
  }
  const bridge = new TelegramBridge({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a seam double for watch and answer only
    seam: () => seam as ExternalConversationSeam,
    host: () => ({}),
    stateStore,
    getClient: (id) => (id === '100001001' ? client : null),
    listConnectedBotIds: () => ['100001001'],
    getBotForTelegramId: () => bot,
    now: () => NOW
  })
  bridge.startWatching()
  let updateId = 900
  let chain = 0
  /** Posts the prompt in a group thread and returns its first button's data. */
  const post = async (prompt: ConnectorPrompt, words: string): Promise<string> => {
    chain++
    listener!({
      kind: 'prompt',
      conversation: {
        source: 'telegram',
        externalId: `telegram:100001001:-100500:chain:${chain}`
      },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt
    })
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes(words)
        )
      ).toBe(true)
    )
    const sent = fake.recordedCalls.find(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes(words)
    )
    return callbackData(sent?.body.reply_markup)
  }
  const tap = async (from: number, data: string): Promise<Record<string, unknown> | undefined> => {
    const id = `cb-${++updateId}`
    const routed = await router.routeUpdate(CRED, {
      update_id: updateId,
      callback_query: { id, from: { id: from, is_bot: false, first_name: 'X' }, data }
    })
    if (routed.kind === 'callback') {
      await bridge.handleCallback(routed)
    }
    return fake.recordedCalls.find(
      (c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === id
    )?.body
  }
  const approval = (promptId: string, summary: string): ConnectorPrompt => ({
    kind: 'approval',
    promptId,
    tool: 'bash',
    summary,
    raisedBy: 'conversation',
    options: [
      { id: 'allow', label: 'Approve' },
      { id: 'deny', label: 'Deny' }
    ]
  })
  return { bridge, answered, post, tap, approval }
}

describe('Telegram approvals (BAD-1868)', () => {
  it('only the owner approves by default; the prompt stays open for them', async () => {
    const { bridge, answered, post, tap, approval } = await harness()
    const data = await post(approval('p1', 'Deploy staging?'), 'Deploy staging?')
    const refused = await tap(MEMBER, data)
    expect(refused).toMatchObject({
      text: "Only the owner approves Scout's tool requests. It stays open for them.",
      show_alert: true
    })
    expect(answered).not.toHaveBeenCalled()
    await tap(OWNER, data)
    expect(answered).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      'p1',
      'allow',
      expect.anything()
    )
    bridge.stopWatching()
  })

  it('with everyone chosen a member approves, as upstream allows', async () => {
    const { bridge, answered, post, tap, approval } = await harness('askers')
    const data = await post(approval('p2', 'Run migration?'), 'Run migration?')
    await tap(MEMBER, data)
    expect(answered).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'p2',
      'allow',
      expect.anything()
    )
    bridge.stopWatching()
  })

  it('a member still answers a question by default', async () => {
    const { bridge, answered, post, tap } = await harness()
    const data = await post(
      {
        kind: 'question',
        promptId: 'q1',
        question: 'Which branch?',
        options: [{ id: 'main', label: 'main' }]
      },
      'Which branch?'
    )
    await tap(MEMBER, data)
    expect(answered).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'q1',
      'main',
      expect.anything()
    )
    bridge.stopWatching()
  })
})

describe("an MCP server's form in Telegram (BAD-1921)", () => {
  const form = (promptId: string, words: string): ConnectorPrompt => ({
    kind: 'question',
    promptId,
    question: words,
    personOnly: true,
    options: [
      { id: '1', label: 'Accept' },
      { id: '2', label: 'Decline' }
    ]
  })

  it("refuses a member's tap with a reason, even with everyone approving, and takes the owner's", async () => {
    for (const approvers of [undefined, 'askers'] as const) {
      const { bridge, answered, post, tap } = await harness(approvers)
      const data = await post(form('f1', 'Share your calendar?'), 'Share your calendar?')
      expect(await tap(MEMBER, data)).toMatchObject({
        text: 'Only the owner answers this form for Scout. It stays open for them.',
        show_alert: true
      })
      expect(answered).not.toHaveBeenCalled()
      await tap(OWNER, data)
      expect(answered).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'f1',
        { optionId: '1', byOwner: true },
        expect.anything()
      )
      bridge.stopWatching()
    }
  })
})
