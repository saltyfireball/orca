// BAD-1591: upstream's closer of finished bot side chats follows the fork's auto-close rule. Through
// upstream's real closeFinishedBotChat, the real chat host rig, items store and orchestration db, the
// fork's real auto-closed record and its real mail reopen hook: with forkBotChatAutoClose off a
// finished side chat stays open; on, it waits the grace, then closes with a Home Chat row, and mail
// for it reopens it. A chat the owner typed into within the idle window is kept.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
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
import { closeFinishedBotChat } from '../../bots/bot-finished-chat-close'
import { BotItemWriteRevisions } from '../../bots/bot-item-write-revisions'
import { BotItemsStore } from '../../bots/bot-items-store'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { isAutoClosedChat, resetAutoClosedRegistryForTest } from './bot-chat-auto-closed-registry'
import { forkReopenAutoClosedChat } from './bot-chat-reopen'
import {
  forkFinishedChatCloseHold,
  resetForkFinishedChatCloseForTests,
  setForkFinishedChatCloseClockForTests
} from './upstream-finished-chat-close'

const homeRows = vi.hoisted(() => [] as { chat: string; text: string }[])
vi.mock('../../bots/bot-chat-status-line', async (importOriginal) => ({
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
  await r.host.setSessionTabVisibility(SIDE, true)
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
  await r.host.setSessionTabVisibility(HOME, true)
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
  const runtime = asStub<OrcaRuntimeService>({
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
      await r.host.setSessionTabVisibility(sessionId, true)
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
        hasItemsInChats: async (id: string, chats: readonly string[]) =>
          store.hasItemsInChats(id, chats),
        openInChats: async (id: string, chats: readonly string[], limit: number) =>
          store.openInChats(id, chats, limit)
      })
    }
  })
  const reader = readAgentSessionRecordStore()!
  const createdAt = reader.getRecord(SIDE)!.createdAt
  const place = (id: OrcaSessionId = SIDE) => sessionTabPlaceCheck(reader)(id)
  return { runtime, createdAt, place }
}

describe("upstream's finished side chat closer under the fork's rule (BAD-1591)", () => {
  it('closes nothing with forkBotChatAutoClose off', async () => {
    const { runtime, createdAt, place } = await setup({ forkBotChatAutoClose: false })
    setForkFinishedChatCloseClockForTests(() => createdAt + 48 * 60 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(false)
    expect(place()).toBe('tab')
    expect(homeRows).toEqual([])
  })

  it('waits the grace, then closes with a Home Chat row, and mail for it reopens it', async () => {
    const { runtime, createdAt, place } = await setup({ forkBotChatAutoCloseGraceMinutes: 10 })
    setForkFinishedChatCloseClockForTests(() => createdAt + 2 * MINUTE)
    expect(await closeFinishedBotChat(runtime, bot.id, SIDE, 'task')).toBe(false)
    expect(place()).toBe('tab')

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
