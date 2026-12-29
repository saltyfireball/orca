// BAD-1675: upstream's sweep of a deleted bot's chats (createDeletedBotOrphanSweeper, v1.4.302)
// follows the fork's auto-close rule like the other closers (BAD-1591). Through upstream's real start
// pass and daily quiet pass, the real chat host rig and journal, and the fork's real auto-closed
// record and mail reopen hook: with forkBotChatAutoClose off neither pass closes the chat; a chat the
// owner typed into within the idle window is kept (BAD-1621); a chat the sweep closes joins the
// record, and mail for it reopens it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { QUIET_BOT_CHAT_CLOSE_MS } from '../../bots/chats/bot-finished-chat-close'
import {
  closeFinishedBotChatsOnStart,
  closeQuietBotChats
} from '../../bots/chats/bot-finished-chat-sweeps'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { isAutoClosedChat, resetAutoClosedRegistryForTest } from './bot-chat-auto-closed-registry'
import { forkReopenAutoClosedChat } from './bot-chat-reopen'
import { withFlatParts } from '../flat-runtime.test-fixture'
import {
  resetForkFinishedChatCloseForTests,
  setForkFinishedChatCloseClockForTests
} from './upstream-finished-chat-close'

const CHAT = testOrcaSessionId('5c3e7f88-3b9a-4e77-9f65-3d3cae5e4300')
const GONE_FOLDER = 'fw-removed-bot-4300'
const DAY = 24 * 60 * 60_000

const location: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(GONE_FOLDER),
  workspaceKind: 'folder'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs for real host/store invariants.
const asStub = <T>(stub: unknown) => stub as T

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
let dir: string | undefined

afterEach(async () => {
  resetForkFinishedChatCloseForTests()
  resetAutoClosedRegistryForTest()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  void (dir && rmSync(dir, { recursive: true, force: true }))
  rig = db = dir = undefined
})

/** A chat open in a tab in the home of a local bot that was deleted, eight quiet days later. */
async function setup(settings: Record<string, unknown>) {
  dir = mkdtempSync(join(tmpdir(), 'orca-fork-deleted-bot-chat-'))
  installFakeAppEnvironment({ getPath: () => dir! })
  const botsRoot = join(dir, 'bots')
  const d = (db = new OrchestrationDb(join(dir, 'orchestration.db')))
  let clock = HOST_TEST_NOW
  const r = (rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    location,
    now: () => clock
  }))
  setStructuredAgentSessionHost(r.host)
  await eventually(() =>
    expect(r.host.collaboratorsForTests().sessions.get(CHAT)?.child?.phase).toBe('ready')
  )
  // Upstream 1.4.304's sweep never closes a chat in a tab: this one's tab was closed to the background.
  await r.host.tabs.setSessionTabVisibility(CHAT, false, undefined, { background: true })
  await r.store.pinLaunchDirectory(CHAT, join(botsRoot, 'removed-bot'))
  const runtime = asStub<OrcaRuntimeService>(
    withFlatParts({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [], assertEnabled: () => {} },
      requireStore: () => ({
        getSettings: () => settings,
        getFolderWorkspace: () => undefined,
        getFolderWorkspaces: () => [],
        getBots: () => [],
        getBotsIncludingPending: () => []
      }),
      chatTabPeople: () => ['owner'],
      teammateChatTabSessionIds: () => new Set<string>(),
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
      getExternalConversationSeam: () => ({ linkForSession: () => undefined })
    })
  )
  const createdAt = readAgentSessionRecordStore()!.getRecord(CHAT)!.createdAt
  clock = createdAt + QUIET_BOT_CHAT_CLOSE_MS + DAY
  setForkFinishedChatCloseClockForTests(() => clock)
  const place = () => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(CHAT)
  const sweepBoth = async () =>
    (await closeFinishedBotChatsOnStart(runtime, botsRoot)) +
    (await closeQuietBotChats(runtime, clock, undefined, undefined, botsRoot))
  return { runtime, createdAt, place, sweepBoth, rig: r, botsRoot }
}

/** A message the owner typed into the chat, in its real journal, observed at `at`. */
async function ownerTyped(r: QueuedMessageTestRig, at: number) {
  await r.journal(CHAT).appendItem(
    { provider: 'codex', threadId: 'thread-removed', turnId: 'turn-owner', ordinal: 0 },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Keep this one around.' }] },
    {
      fence: r.host.collaboratorsForTests().sessions.get(CHAT)!.child!.fence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      observedAt: at
    }
  )
}

describe("upstream's deleted-bot chat sweep under the fork's rule (BAD-1675)", () => {
  it('closes nothing at start or in the daily pass with forkBotChatAutoClose off', async () => {
    const { place, sweepBoth } = await setup({ forkBotChatAutoClose: false })
    expect(await sweepBoth()).toBe(0)
    expect(place()).toBe('background')
    expect(await isAutoClosedChat(CHAT)).toBe(false)
  })

  it('keeps a chat the owner typed into within the idle window', async () => {
    const {
      place,
      sweepBoth,
      createdAt,
      rig: r
    } = await setup({
      forkBotChatAutoCloseIdleHours: 30 * 24
    })
    await ownerTyped(r, createdAt + 60_000)
    expect(await sweepBoth()).toBe(0)
    expect(place()).toBe('background')
  })

  it('closes it with the switch on into the reopen record, and mail for it reopens it', async () => {
    const { place, runtime, botsRoot } = await setup({})
    expect(await closeFinishedBotChatsOnStart(runtime, botsRoot)).toBe(1)
    expect(place()).toBe('closed')
    expect(await isAutoClosedChat(CHAT)).toBe(true)

    expect(await forkReopenAutoClosedChat(`orca_session_id:${CHAT}`)).toBe(true)
    expect(place()).toBe('tab')
    expect(await isAutoClosedChat(CHAT)).toBe(false)
  })
})
