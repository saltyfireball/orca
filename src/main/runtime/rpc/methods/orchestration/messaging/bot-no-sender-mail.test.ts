import '../../../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import {
  DOCS_CHAT,
  RANGER_CHAT,
  RANGER_THREAD,
  setupBotMail,
  withChat
} from './bot-recipient.test-fixture'
import { readAnswerSenderSnapshot } from '../../../../../../shared/agent-session/journal/answer-sender-snapshot'
import { structuredMailSource } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (importOriginal) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await importOriginal<typeof RecipientRouting>()
  )
)

// BAD-742: a service with no terminal or chat (Aria's bot_chat_reply) mails a bot's chat as the owner.
describe('mail to a bot chat from a sender with no terminal', () => {
  const h = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let reply: ReturnType<typeof setupBotMail>['reply']
  beforeEach(() => {
    ;({ db, runtime, reply } = setupBotMail(h))
  })
  afterEach(() => h.cleanup())

  it('lands in the chat the message names, as the owner own words', async () => {
    const receipt = JSON.parse(
      JSON.stringify(
        await h.call(
          'orchestration.send',
          {
            to: 'bot:Docs',
            chat: DOCS_CHAT,
            type: 'handoff',
            subject: 'From a service',
            body: 'use pnpm'
          },
          { runtime }
        )
      )
    )
    expect(receipt.message).toMatchObject({
      to_handle: `orca_session_id:${DOCS_CHAT}`,
      type: 'handoff'
    })
    expect(db.inbox.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)).toHaveLength(1)
  })

  // BAD-1075: the card names a service by the bot it names, else by the computer, never "an agent".
  async function serviceMail(params: Record<string, unknown>) {
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue('Test Mac')
    await h.call(
      'orchestration.send',
      { to: 'bot:Docs', chat: DOCS_CHAT, type: 'status', subject: 'Note', body: 'hi', ...params },
      { runtime }
    )
    const [message] = db.inbox.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)
    const source = structuredMailSource({
      db,
      mailboxHandle: `orca_session_id:${DOCS_CHAT}`,
      dispatchId: null,
      batch: [message!],
      senderSnapshot: () => ({ name: null, agent: null })
    })
    return { saved: readAnswerSenderSnapshot(message!.answer_sender_snapshot), source }
  }

  it('shows the bot a service names as that bot', async () => {
    const { saved, source } = await serviceMail({ serviceName: 'ranger' })
    expect(saved).toMatchObject({ name: 'Ranger', bot: true })
    expect(source.senders[0]).toMatchObject({ name: 'Ranger', bot: true })
  })

  it('names the computer when the service gives no name', async () => {
    const { source } = await serviceMail({})
    expect(source.senders[0]).toMatchObject({ name: 'a service on Test Mac' })
    expect(source.senders[0]?.bot).toBeUndefined()
  })

  // BAD-1093: a service has no mailbox, so --reply-to names the bot chat its answer goes to.
  describe('a service question with --reply-to', () => {
    const ask = (params: Record<string, unknown>) =>
      h.call(
        'orchestration.send',
        {
          to: 'bot:Docs',
          chat: DOCS_CHAT,
          type: 'question',
          subject: 'Which package manager?',
          body: 'For the install page.',
          serviceName: 'scheduler',
          ...params
        },
        { runtime }
      )
    const askedId = () => db.inbox.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)[0]!.id
    const answer = () => reply(DOCS_CHAT, { id: askedId(), body: 'pnpm, version 9.' })

    it('mails the answer into the named chat, from the bot that answered, on the thread', async () => {
      await ask({ replyTo: 'bot:Ranger', replyChat: `chat:${RANGER_CHAT}` })
      const asked = db.inbox.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)[0]!
      expect(JSON.parse(asked.payload!).botRequest.answerAppears).toContain("Ranger's chat")
      await answer()
      const [reply] = db.inbox.getAllMessagesForHandle(`orca_session_id:${RANGER_CHAT}`)
      expect(reply).toMatchObject({
        from_handle: `orca_session_id:${DOCS_CHAT}`,
        reply_to: asked.id,
        thread_id: asked.thread_id ?? asked.id,
        body: 'pnpm, version 9.'
      })
      expect(JSON.parse(reply!.payload!).botAnswer.from).toBe('Docs')
      expect(db.inbox.getAllMessagesForHandle('unknown')).toHaveLength(0)
    })

    it("goes to the reply-to bot's Home Chat without --reply-chat", async () => {
      withChat.mockImplementation((botId, _of, work) =>
        work(botId === 'ranger' ? RANGER_THREAD : DOCS_CHAT)
      )
      await ask({ replyTo: 'bot:Ranger' })
      await answer()
      expect(db.inbox.getAllMessagesForHandle(`orca_session_id:${RANGER_THREAD}`)).toHaveLength(1)
    })

    it('tells the answering bot a reply has no route without --reply-to, and stores none', async () => {
      await ask({})
      await expect(answer()).rejects.toMatchObject({ code: 'reply_no_route' })
      expect(db.inbox.getAllMessagesForHandle('unknown')).toHaveLength(0)
    })

    it('refuses a bot that is not here, and a chat that is not its, before sending', async () => {
      await expect(ask({ replyTo: 'bot:Nobody' })).rejects.toMatchObject({ code: 'bot_not_found' })
      await expect(ask({ replyTo: 'bot:Ranger', replyChat: DOCS_CHAT })).rejects.toMatchObject({
        code: 'bot_chat_not_found'
      })
      expect(db.inbox.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)).toHaveLength(0)
    })
  })
})
