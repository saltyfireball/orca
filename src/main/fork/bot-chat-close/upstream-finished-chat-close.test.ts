// BAD-1591: upstream's closer of finished bot side chats follows the fork's auto-close rule. Through
// upstream's real closeFinishedBotChat, the real chat host rig, items store and orchestration db, the
// fork's real auto-closed record and its real mail reopen hook: with forkBotChatAutoClose off a
// finished side chat stays open; on, it waits the grace, then closes with a Home Chat row, and mail
// for it reopens it. A chat the owner typed into within the idle window is kept.
// BAD-1621: the owner's message is read from the chat's journal, so a mail turn after it (the chat's
// last turn) does not hide it from either closer.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { BotChatTreeChat } from '../../../shared/bots/chat-tree/bot-chat-tree'
import { forkBotChatCloseVerdict } from '../../../shared/fork/bot-chat-auto-close'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { closeFinishedBotChat } from '../../bots/chats/bot-finished-chat-close'
import { BotItemWriteRevisions } from '../../bots/items/bot-item-write-revisions'
import { BotItemsStore } from '../../bots/items/bot-items-store'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { isAutoClosedChat, resetAutoClosedRegistryForTest } from './bot-chat-auto-closed-registry'
import { forkReopenAutoClosedChat } from './bot-chat-reopen'
import { runtimeBotChatAutoCloseDeps } from './bot-chat-auto-close-service'
import { withFlatParts } from '../flat-runtime.test-fixture'
import {
  forkFinishedChatCloseHold,
  resetForkFinishedChatCloseForTests,
  setForkFinishedChatCloseClockForTests
} from './upstream-finished-chat-close'

const homeRows = vi.hoisted(() => [] as { chat: string; text: string }[])
vi.mock('../../bots/chats/bot-chat-status-line', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeInChat: (chat: string, body: { text: string }) => homeRows.push({ chat, text: body.text })
}))

const HOME = testOrcaSessionId('7b2d5e66-2a8f-4d66-8e54-2c2b9d4d3200')
const SIDE = testOrcaSessionId('7b2d5e66-2a8f-4d66-8e54-2c2b9d4d3201')
const FOLDER = 'fw-bot-3200'
const MINUTE = 60_000

const bot: Bot = {
  id: 'bot-3200',
  name: 'Tern',
  hostId: 'local',
  folder: 'tern',
  folderWorkspaceId: FOLDER,
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: HOME,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const location: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(FOLDER),
  workspaceKind: 'folder'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs for real host/store invariants.
const asStub = <T>(stub: unknown) => stub as T

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
let items: BotItemsStore | undefined
let dir: string | undefined

afterEach(async () => {
  resetForkFinishedChatCloseForTests()
  resetAutoClosedRegistryForTest()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  items?.dispose()
  void (dir && rmSync(dir, { recursive: true, force: true }))
  rig = db = items = dir = undefined
  homeRows.length = 0
})

/** A finished side chat (its one item done), idle and off-screen, beside the bot's Home chat. */
async function setup(settings: Record<string, unknown>) {
  dir = mkdtempSync(join(tmpdir(), 'orca-fork-side-chat-close-'))
  installFakeAppEnvironment({ getPath: () => dir! })
  const d = (db = new OrchestrationDb(join(dir, 'orchestration.db')))
  const store = (items = BotItemsStore.open(join(dir, 'bot-items.sqlite')))
  const r = (rig = await createQueuedMessageTestRig({ sessionId: SIDE, location }))
  setStructuredAgentSessionHost(r.host)
  await eventually(() =>
    expect(r.host.collaboratorsForTests().sessions.get(SIDE)?.child?.phase).toBe('ready')
  )
  // Upstream 1.4.304's closer never closes a chat in a tab: this one's tab was closed to the background.
  await r.host.tabs.setSessionTabVisibility(SIDE, false, undefined, { background: true })
  const home = await r.host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId: HOME,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId: 'thread-home' },
      location
    })
  )
  expect(home).toMatchObject({ ok: true })
  await r.host.tabs.setSessionTabVisibility(HOME, true)
  const actor = { kind: 'bot' as const, botId: bot.id, chatId: SIDE }
  const added = store.add(
    {
      ownerBotId: bot.id,
      chatId: SIDE,
      status: 'working',
      source: { kind: 'chat', title: 'Ship PR' },
      title: 'Ship PR',
      links: []
    },
    actor
  )
  store.close(added.uid, 'done', 'Shipped', actor, undefined)
  const runtime = asStub<OrcaRuntimeService>(
    withFlatParts({
      ensureStructuredAgentSessionHost: async () => {},
      requireStore: () => ({ getSettings: () => settings }),
      bots: { list: () => [bot], assertEnabled: () => {} },
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      publishStructuredAgentSessionTab: async ({ sessionId }: { sessionId: string }) => {
        await r.host.tabs.setSessionTabVisibility(sessionId, true)
      },
      focusLaunchedChatInHostWindow: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => [],
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExternalConversationSeam: () => ({ linkForSession: () => undefined }),
      botItems: {
        itemWrites: new BotItemWriteRevisions(),
        existingStore: async () => ({
          chatsHoldingItems: async (id: string, chats: readonly string[]) =>
            store.chatsHoldingItems(id, chats),
          openInChats: async (id: string, chats: readonly string[], limit: number) =>
            store.openInChats(id, chats, limit)
        })
      }
    })
  )
  const reader = readAgentSessionRecordStore()!
  const createdAt = reader.getRecord(SIDE)!.createdAt
  const place = (id: OrcaSessionId = SIDE) => sessionTabPlaceCheck(reader)(id)
  return { runtime, createdAt, place, rig: r }
}

describe("upstream's finished side chat closer under the fork's rule (BAD-1591)", () => {
  it('closes nothing with forkBotChatAutoClose off', async () => {
    const { runtime, createdAt, place } = await setup({ forkBotChatAutoClose: false })
    setForkFinishedChatCloseClockForTests(() => createdAt + 48 * 60 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(false)
    expect(place()).toBe('background')
    expect(homeRows).toEqual([])
  })

  it('waits the grace, then closes with a Home Chat row, and mail for it reopens it', async () => {
    const { runtime, createdAt, place } = await setup({ forkBotChatAutoCloseGraceMinutes: 10 })
    setForkFinishedChatCloseClockForTests(() => createdAt + 2 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(false)
    expect(place()).toBe('background')

    setForkFinishedChatCloseClockForTests(() => createdAt + 11 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(true)
    expect(place()).toBe('closed')
    expect(homeRows).toHaveLength(1)
    expect(homeRows[0]!.chat).toBe(HOME)
    expect(homeRows[0]!.text).toMatch(/^Closed chat ".*" - done.*\[chat:/)
    expect(homeRows[0]!.text).toContain(`[chat:${SIDE}]`)
    expect(await isAutoClosedChat(SIDE)).toBe(true)

    expect(await forkReopenAutoClosedChat(`orca_session_id:${SIDE}`)).toBe(true)
    expect(place()).toBe('tab')
    expect(await isAutoClosedChat(SIDE)).toBe(false)
  })
})

/** Another agent's mail, as Orca writes it into the chat. */
const MAIL_FROM: NonNullable<AgentJournalMessageItem['from']> = {
  kind: 'agent',
  senders: [
    {
      party: { address: 'agent:release-desk', terminalHandle: null, orcaSessionId: null },
      name: 'Release desk',
      relation: 'none'
    }
  ],
  orchestration: null
}

let ordinal = 0
/** A user message row in the side chat's real journal, observed at `at`. */
async function message(
  r: QueuedMessageTestRig,
  text: string,
  at: number,
  extra: Partial<AgentJournalMessageItem> = {}
) {
  ordinal += 1
  await r.journal(SIDE).appendItem(
    { provider: 'codex', threadId: 'thread-side', turnId: `turn-${ordinal}`, ordinal: 0 },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text }], ...extra },
    {
      fence: r.host.collaboratorsForTests().sessions.get(SIDE)!.child!.fence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      observedAt: at
    }
  )
}

/** The chat's saved last turn: the mail, as the record keeps only its last turn. */
async function lastTurnIsMail(r: QueuedMessageTestRig, at: number) {
  await r.store.updateRecord(SIDE, {
    kind: 'last-turn',
    lastTurn: { state: 'settled', at, prompt: '─ mail from Release desk', reply: 'Noted.' }
  })
}

describe('owner message, then mail, then the closer (BAD-1621)', () => {
  it("upstream's closer keeps the chat inside the idle window, and closes it past the window", async () => {
    const { runtime, createdAt, place, rig: r } = await setup({})
    await message(r, 'Hold on, one more change to the release notes.', createdAt + 5 * MINUTE)
    await message(r, 'Release build passed.', createdAt + 6 * MINUTE, { from: MAIL_FROM })
    await lastTurnIsMail(r, createdAt + 6 * MINUTE)

    setForkFinishedChatCloseClockForTests(() => createdAt + 60 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(false)
    expect(place()).toBe('background')
    expect(homeRows).toEqual([])

    setForkFinishedChatCloseClockForTests(() => createdAt + 25 * 60 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(true)
    expect(place()).toBe('closed')
  })

  it("upstream's closer closes as before when the owner did not type (only mail and the starting message)", async () => {
    const { runtime, createdAt, place, rig: r } = await setup({})
    await message(r, 'Ship the PR.', createdAt + 10_000)
    await message(r, 'Worker finished.', createdAt + 6 * MINUTE, { from: MAIL_FROM })
    await message(r, 'Nightly run.', createdAt + 7 * MINUTE, { origin: 'automation-run' })
    await message(r, 'Relayed by an agent.', createdAt + 8 * MINUTE, { typedBy: { by: 'agent' } })
    await lastTurnIsMail(r, createdAt + 8 * MINUTE)

    setForkFinishedChatCloseClockForTests(() => createdAt + 60 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(true)
    expect(place()).toBe('closed')
  })

  it("the fork's auto-close pass reads the same owner time from the journal", async () => {
    const { createdAt, rig: r } = await setup({})
    const typedAt = createdAt + 5 * MINUTE
    await message(r, 'Hold on, one more change to the release notes.', typedAt)
    await message(r, 'Release build passed.', createdAt + 6 * MINUTE, { from: MAIL_FROM })
    await lastTurnIsMail(r, createdAt + 6 * MINUTE)
    const now = createdAt + 60 * MINUTE
    vi.useFakeTimers({ toFake: ['Date'], now })
    try {
      const deps = runtimeBotChatAutoCloseDeps(
        asStub<OrcaRuntimeService>(
          withFlatParts({
            getOrchestrationDb: () => db!,
            botItems: { store: () => ({ list: async () => ({ items: [] }) }) }
          })
        ),
        {}
      )
      const chat = asStub<BotChatTreeChat>({
        chatId: SIDE,
        title: 'Ship PR',
        origin: 'side',
        live: 'idle',
        lastActiveAt: createdAt + 6 * MINUTE,
        closed: false,
        runningTotal: 0,
        running: [],
        unseen: false
      })
      const facts = await deps.readFacts({ id: bot.id, name: bot.name, homeChatId: HOME }, chat)
      expect(facts.ownerTypedAt).toBe(typedAt)
      expect(
        forkBotChatCloseVerdict(
          { ...facts, chat, cardState: 'unknown' },
          { now, idleMs: 24 * 60 * MINUTE, graceMs: 10 * MINUTE }
        )
      ).toEqual({ close: false, keep: 'owner-typed' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the hold rule (BAD-1591)', () => {
  const at = 1_000_000_000_000
  it('keeps a chat the owner typed into within the idle window, and none past it', () => {
    const record = {
      createdAt: at,
      lastTurn: { state: 'settled' as const, at: at + 5 * MINUTE, prompt: 'One more thing.' }
    }
    expect(forkFinishedChatCloseHold({}, record, at + 60 * MINUTE)).toEqual({
      hold: 'owner-typed'
    })
    expect(forkFinishedChatCloseHold({}, record, at + 25 * 60 * MINUTE)).toBeNull()
    // Orca's own mail turn is not the owner typing.
    const mail = { ...record, lastTurn: { ...record.lastTurn, prompt: '─ mail' } }
    expect(forkFinishedChatCloseHold({}, mail, at + 60 * MINUTE)).toBeNull()
  })
})
