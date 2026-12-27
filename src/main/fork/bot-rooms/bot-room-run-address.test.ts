// BAD-1140 proof: mail to `run:<id>` whose coordinator is a room member session is held to the
// member rule on the session the address resolves to, as mail naming that session is: a chat
// outside the room is refused, a member session is not. Real: orchestration.send, the bot
// recipient resolution and the orchestration DB; faked as the other bot mail tests do: the bot
// list, session tabs and chat host.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import type * as RecipientRouting from '../../runtime/rpc/methods/orchestration/messaging/recipient-routing'
import {
  RANGER_CHAT,
  sessionsOf,
  setupBotMail
} from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'

vi.mock(
  '../../bots/chats/bot-session-tabs',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botSessionTabsMock
)
vi.mock(
  '../../bots/chats/bot-chat-session',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatSessionMock
)
vi.mock(
  '../../bots/chats/bot-chat-mail-hold',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatMailHoldMock
)
vi.mock(
  '../../bots/chats/bot-chat-status-line',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatStatusLineMock
)
vi.mock(
  '../../runtime/rpc/methods/orchestration/messaging/recipient-routing',
  async (importOriginal) =>
    (
      await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture')
    ).recipientRoutingMock(await importOriginal<typeof RecipientRouting>())
)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a member session id passes isOrcaSessionId.
const MEMBER = 'bot-group-member-6a2c9e41-0b7d-4f35-8c19-e4d2a7b0f358' as OrcaSessionId
const OTHER_MEMBER = 'bot-group-member-1f8b3d60-7e2a-4c94-b5d1-90c6e3a2f7b4'
const REFUSAL = 'Group bot sessions accept peer requests only from current members'

describe('run: mail to a room member that coordinates a Run (BAD-1140)', () => {
  const h = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let send: ReturnType<typeof setupBotMail>['send']
  let runId = ''
  const docsSessions = sessionsOf.docs
  const rangerSessions = sessionsOf.ranger
  beforeEach(() => {
    ;({ db, send } = setupBotMail(h))
    sessionsOf.docs = [...docsSessions!, MEMBER]
    sessionsOf.ranger = [...rangerSessions!, OTHER_MEMBER]
    runId = db.runs.createRun({
      objective: 'Sort the tracker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: MEMBER
    }).id
  })
  afterEach(() => {
    sessionsOf.docs = docsSessions!
    sessionsOf.ranger = rangerSessions!
    h.cleanup()
  })

  const ask = (from: string) =>
    send(from, { to: `run:${runId}`, type: 'question', body: 'Which page first?' })

  it('refuses a chat outside the room, as mail naming the member session is', async () => {
    await expect(ask(RANGER_CHAT)).rejects.toThrow(REFUSAL)
    await expect(
      send(RANGER_CHAT, { to: `orca_session_id:${MEMBER}`, type: 'question', body: 'Hi' })
    ).rejects.toThrow(REFUSAL)
    expect(db.inbox.getAllMessagesForHandle(`orca_session_id:${MEMBER}`)).toEqual([])
    expect(db.inbox.getAllMessagesForHandle(`run:${runId}`)).toEqual([])
  })

  it("lets a member session through the member rule (the room's own checks follow)", async () => {
    const result = await ask(OTHER_MEMBER).catch((error: unknown) => error)
    expect(String(result)).not.toContain(REFUSAL)
  })
})
