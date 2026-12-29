// BAD-1121: `agent.read` names where a chat ran (workspace, folder, bot), open or closed. Real RPC
// dispatcher, structured host, record store, journal and room store; faked are the bot list and
// the folder workspace lookup a runtime's store answers.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import SyncDatabase from '../../sqlite/sync-database'
import { runtimeBotGroups } from '../../bots/groups/bot-group-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../../runtime/rpc/methods/agent-conversations/agent-conversation-methods'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  type RestTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { installForkWorkspaceFolders } from '../workspace-folder/workspace-folder-path'
import { withFlatParts, withFlatStores } from '../flat-runtime.test-fixture'
import { AgentEventFeed, setActiveAgentEventFeed } from '../agent-events/agent-event-feed'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const ADA_HOME = '/home/dev/.orca/bots/ada'
const ROOM_HOME = '/home/dev/.orca/bots/rooms/harbor'
const BOTS = [{ id: 'bot-ada', name: 'Ada', folderWorkspaceId: 'ada-home' }]
const MEMBER = 'bot-group-member-bot-ada-1'
const ROOM: BotGroup = {
  id: 'room-1',
  name: 'Harbor',
  hostId: 'local',
  revision: 1,
  folder: ROOM_HOME,
  folderWorkspaceId: 'harbor-home',
  createdAt: 0,
  members: [{ botId: 'bot-ada', sessionId: MEMBER }],
  replyMode: { kind: 'all' }
}
const FOLDERS: Record<string, Partial<FolderWorkspace>> = {
  'ada-home': { id: 'ada-home', folderPath: ADA_HOME },
  'harbor-home': { id: 'harbor-home', folderPath: ROOM_HOME }
}

let rig: RestTestRig
let dispatcher: RpcDispatcher

beforeEach(async () => {
  rig = await createRestTestRig()
  setStructuredAgentSessionHost(rig.host)
  installForkWorkspaceFolders({
    parts: {
      host: {
        requireStore: () => ({
          getFolderWorkspace: (id) => FOLDERS[id] as FolderWorkspace | undefined,
          getProjectGroups: () => []
        })
      }
    }
  })
  const db = new SyncDatabase(':memory:')
  const orchestrationDb = withFlatStores({ db })
  const fake = withFlatParts({
    getRuntimeId: () => 'test-runtime',
    getOrchestrationDb: () => orchestrationDb,
    bots: { list: () => BOTS, enabled: () => true, assertEnabled: () => {} },
    requireStore: () => ({ getSettings: () => ({}) }),
    notifyBotGroupsChanged: () => {},
    ensureStructuredAgentSessionHost: async () => undefined,
    openAgentSessionRecordStore: async () => rig.store
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent.read and the room store read only these.
  const runtime = fake as unknown as OrcaRuntimeService
  runtimeBotGroups(runtime).store.put(ROOM)
  dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  installForkWorkspaceFolders(null)
  await rig.dispose()
})

async function chat(sessionId: string, location: AgentSessionExecutionLocation): Promise<void> {
  const attached = await rig.host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: '0'.repeat(64)
      },
      location
    })
  )
  expect(attached.ok).toBe(true)
}

async function read(sessionId: string) {
  const reply = await dispatcher.dispatch({
    id: 'req-1',
    authToken: 'tok',
    method: 'agent.read',
    params: { id: `orca_session_id:${sessionId}` }
  })
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply))
  }
  return reply.result as Record<string, unknown>
}

const worktree = (workspaceId: string): AgentSessionExecutionLocation => ({
  ...HOST_TEST_LOCATION,
  workspaceId
})
const folder = (id: string): AgentSessionExecutionLocation => ({
  ...HOST_TEST_LOCATION,
  workspaceId: `folder:${id}`,
  workspaceKind: 'folder'
})

describe('agent.read names where the chat ran', () => {
  it('an open chat: its worktree, the folder it runs in, no bot; existing fields unchanged', async () => {
    await chat('chat-open-1', worktree('repo-1::/work/app'))
    await rig.host.tabs.setSessionTabVisibility('chat-open-1', true)
    expect(await read('chat-open-1')).toEqual({
      orcaSessionId: 'chat-open-1',
      kind: 'chat',
      agent: 'codex',
      source: 'chat',
      entries: [],
      limited: false,
      workspace: { id: 'repo-1::/work/app', path: '/work/app' },
      cwd: '/work/app',
      bot: null,
      lastTurn: null
    })
  })

  it("names the last turn this host's agent event feed saw end (BAD-1126)", async () => {
    await chat('chat-open-1', worktree('repo-1::/work/app'))
    const feed = new AgentEventFeed(null)
    setActiveAgentEventFeed(feed)
    try {
      const end = { kind: 'chat', agentId: 'chat-open-1', title: null, workspaceId: null } as const
      const at = { bot: null, detail: null, occurredAt: Date.now() }
      feed.append({ ...end, ...at, event: 'finished', occurrenceId: 't7', turnId: 't7' }, 'a')
      feed.append({ ...end, ...at, event: 'question', occurrenceId: 'p1', turnId: null }, 'b')
      expect(await read('chat-open-1')).toMatchObject({
        lastTurn: { id: 't7', number: null, endedAt: at.occurredAt }
      })
    } finally {
      setActiveAgentEventFeed(null)
    }
  })

  it('a closed chat whose tab is gone still names its workspace and folder from its record', async () => {
    await chat('chat-closed-1', worktree('repo-1::/work/old'))
    await rig.host.tabs.setSessionTabVisibility('chat-closed-1', true)
    await rig.host.close('chat-closed-1', 'evict')
    await rig.host.tabs.setSessionTabVisibility('chat-closed-1', false)
    expect(await read('chat-closed-1')).toMatchObject({
      workspace: { id: 'repo-1::/work/old', path: '/work/old' },
      cwd: '/work/old',
      bot: null
    })
  })

  it("a bot's Home chat names the bot and its home folder", async () => {
    await chat('chat-home-1', folder('ada-home'))
    expect(await read('chat-home-1')).toMatchObject({
      workspace: { id: 'folder:ada-home', path: ADA_HOME },
      cwd: ADA_HOME,
      bot: { id: 'bot-ada', name: 'Ada' }
    })
  })

  it("a room member session names its member bot and the room's folder", async () => {
    await chat(MEMBER, folder('harbor-home'))
    expect(await read(MEMBER)).toMatchObject({
      workspace: { id: 'folder:harbor-home', path: ROOM_HOME },
      cwd: ROOM_HOME,
      bot: { id: 'bot-ada', name: 'Ada' }
    })
  })

  it('a chat in a folder workspace this computer no longer has leaves its folder null', async () => {
    await chat('chat-gone-1', folder('removed'))
    expect(await read('chat-gone-1')).toMatchObject({
      workspace: { id: 'folder:removed', path: null },
      cwd: null,
      bot: null
    })
  })
})
