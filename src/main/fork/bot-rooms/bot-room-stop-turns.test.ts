// BAD-1306: `fork.botRooms.stop` counts the member turns it stopped, not the members it asked. The
// real RPC dispatcher, room store (SQLite), BotGroupRuntime and room Stop run against a real chat
// host (the queued-message rig) holding both members' chats; faked are the bot list and settings.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ForkBotRoomStopResult } from '../../../shared/fork/bot-rooms'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { forkBotRoomMethods } from '../../runtime/rpc/methods/fork/fork-bot-rooms'
import { botRoomStopText } from '../../../cli/fork/bot-room-handlers'
import { OwnerTokenStore } from '../owner-token/owner-token-store'
import { resetForkInboxSourcesForTests } from '../idle-recovery/idle-recovery-sources'
import { room } from '../bot-room-hops/bot-room-hops-test-room'

const ADA_CHAT = '3f1b7c20-8d4e-4a96-b5f2-6e0c9d1a7b34'
const BO_CHAT = '9a6e2d51-4c7b-4f08-a3d9-1b5e8c2f6a70'

let dir = ''
let rig: QueuedMessageTestRig

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bot-room-stop-'))
  rig = await createQueuedMessageTestRig({ sessionId: ADA_CHAT })
  const second = hostTestAttachParams(null, {
    envelope: {
      sessionId: BO_CHAT,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    providerHandle: { kind: 'codex', threadId: `${THREAD}-bo` }
  })
  expect(await rig.host.attach(QUEUED_RIG_CALLER, second)).toMatchObject({ ok: true })
  setStructuredAgentSessionHost(rig.host)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  resetForkInboxSourcesForTests()
  await rig.dispose()
  rmSync(dir, { recursive: true, force: true })
})

/** A room of Ada and Bo whose member chats are the rig's two chats. */
async function setup() {
  const r = room({})
  r.groups.store.put({
    ...r.group,
    members: [
      { botId: 'bot-a', sessionId: ADA_CHAT },
      { botId: 'bot-b', sessionId: BO_CHAT }
    ]
  })
  const tokens = new OwnerTokenStore(dir)
  const token = (await tokens.mint()).token
  const dispatcher = new RpcDispatcher({
    runtime: r.runtime,
    methods: [...forkBotRoomMethods(() => tokens)]
  })
  const stop = async (): Promise<ForkBotRoomStopResult> => {
    const response = await dispatcher.dispatch({
      id: 'req-1',
      authToken: 'tok',
      method: 'fork.botRooms.stop',
      params: { ownerToken: token, groupId: r.group.id }
    })
    if (!response.ok) {
      throw new Error(`stop refused: ${JSON.stringify(response)}`)
    }
    return response.result as ForkBotRoomStopResult
  }
  return { stop }
}

/** Ada's chat runs a turn, as a room post's send leaves it. */
async function adaTurnRunning() {
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  const journal = rig.host.collaboratorsForTests().sessions.get(ADA_CHAT)!.journal
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${working}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${working}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(working),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

describe('room Stop counts running turns (BAD-1306)', () => {
  it('stops nothing in a room where nothing runs, though it asked both members', async () => {
    const { stop } = await setup()
    const result = await stop()
    expect(result).toEqual({
      stopped: 0,
      asked: 2,
      members: [
        { bot: 'Ada', wasRunning: false, stopped: false },
        { bot: 'Bo', wasRunning: false, stopped: false }
      ],
      refused: []
    })
    expect(botRoomStopText(result, 'Harbor')).toBe(
      'Nothing was running in Harbor; its members will start nothing from earlier posts.'
    )
  })

  it('stops the one member whose turn runs, and names it', async () => {
    const { stop } = await setup()
    await adaTurnRunning()
    const result = await stop()
    expect(result).toEqual({
      stopped: 1,
      asked: 2,
      members: [
        { bot: 'Ada', wasRunning: true, stopped: true },
        { bot: 'Bo', wasRunning: false, stopped: false }
      ],
      refused: []
    })
    expect(botRoomStopText(result, 'Harbor')).toBe('Stopped 1 running turn in Harbor (Ada).')
  })
})
