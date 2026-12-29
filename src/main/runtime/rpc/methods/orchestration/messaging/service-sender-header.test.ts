import '../../../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import { DOCS_CHAT, setupBotMail } from './bot-recipient.test-fixture'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { structuredMailMessage } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'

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

// BAD-1265: a service's mail reached the receiving bot as `From: UNKNOWN (unknown)` and "your
// owner's agent", though its card named the service. The bot reads the name and computer too.
describe('the bot a service mails reads who sent it', () => {
  const h = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  beforeEach(() => {
    ;({ db, runtime } = setupBotMail(h))
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue('Home Desk')
    vi.spyOn(runtime.parts.host, 'pairedDeviceName').mockImplementation((id) =>
      id === 'device_build' ? 'Build Box' : null
    )
  })
  afterEach(() => h.cleanup())

  /** As a paired computer's CLI reaches this one: the dispatcher, with the device it paired as. */
  async function send(params: Record<string, unknown>, pairedDeviceId?: string) {
    const response = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch(
      {
        id: 'service_send',
        authToken: 'device-token',
        method: 'orchestration.send',
        params: {
          to: 'bot:Docs',
          chat: DOCS_CHAT,
          subject: 'Release notes',
          body: 'Ready.',
          ...params
        },
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      },
      pairedDeviceId
        ? {
            authenticatedCallerFingerprint: 'fingerprint_build',
            pairedDeviceId,
            clientKind: 'runtime'
          }
        : {}
    )
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true })
    const [message] = db.inbox.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)
    // The chat's turn text, as the receiving bot is given it.
    const { body } = structuredMailMessage({
      db,
      mailboxHandle: `orca_session_id:${DOCS_CHAT}`,
      dispatchId: null,
      message: message!,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: null, agent: null }),
      followUp: undefined
    })
    const block = body.blocks[0]
    const text = block?.type === 'text' ? block.text : ''
    return {
      header: text.split('\n')[0],
      payload: JSON.parse(message!.payload!),
      message: message!
    }
  }

  it('names a service from a paired computer by its name and that computer', async () => {
    const { header, payload } = await send(
      { type: 'handoff', serviceName: 'Relay', replyTo: 'bot:Ranger' },
      'device_build'
    )
    expect(header).toBe('──── From: Relay (service on Build Box) (handoff) ────')
    expect(payload.botRequest.from).toBe('Relay (service on Build Box)')
    expect(payload.botRequest.answerAppears).toContain("Ranger's chat")
  })

  it('names an unnamed service by the computer it ran on', async () => {
    const { header, payload } = await send({ type: 'question', replyTo: 'bot:Ranger' })
    expect(header).toBe('──── From: a service on Home Desk (question) ────')
    expect(payload.botRequest.from).toBe('a service on Home Desk')
  })

  it('shows the bot a service names, from the computer it ran on', async () => {
    const { header, payload } = await send(
      { type: 'status', serviceName: 'ranger' },
      'device_build'
    )
    expect(header).toBe('──── From: Ranger (service on Build Box) (status) ────')
    expect(payload.botRequest.from).toBe('Ranger (service on Build Box)')
  })

  it('names a service on mail with no request record by its saved name', async () => {
    const { message } = await send({ type: 'status', serviceName: 'Relay' }, 'device_build')
    // Mail to a worker (BAD-1222) has no bot request record: only the card's saved sender.
    const header = formatMessageBanner(message).split('\n')[0]
    expect(header).toBe('──── From: Relay (service) (status) ────')
  })
})
