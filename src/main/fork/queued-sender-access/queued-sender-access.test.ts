// BAD-2165: a waiting message whose sender lost the bot before its turn, on a real chat host with its
// journal on disk and a scripted agent.
import { afterEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { Bot, BotMember } from '#shared/bot-types'
import { readCarriedMessages } from '../../external-conversations/external-conversation-returned-carry'
import {
  hostTestMessage,
  hostTestOperationId,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { typedByOf } from '../../runtime/rpc/callers/rpc-caller-typed-by'
import { installForkQueuedSenderAccess } from './install-queued-sender-access'
import { withFlatParts } from '../flat-runtime.test-fixture'

type HostFields = Pick<
  AgentJournalMessageItem,
  'asker' | 'connectorConversation' | 'origin' | 'typedBy'
>

const ROBIN = 'acct-robin'
const TELEGRAM_CHAT = 'telegram:7001:555:dm'
const LARK_CHAT = 'cli_sample:oc_team'

let rig: QueuedMessageTestRig | undefined
let bot: Pick<Bot, 'id' | 'folderWorkspaceId' | 'members' | 'shares' | 'telegramBots' | 'larkApps'>

afterEach(async () => {
  installForkQueuedSenderAccess(null)
  await rig?.dispose()
  rig = undefined
})

const member = (source: 'telegram' | 'lark', workspaceId: string, id: string): BotMember => ({
  source,
  workspaceId,
  id,
  name: 'Robin'
})

async function busyChat(): Promise<{ current: QueuedMessageTestRig; working: string }> {
  bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    members: [member('telegram', '7001', '42'), member('lark', 'cli_sample', 'ou_robin')],
    shares: [
      {
        kind: 'account',
        shareId: 's1',
        accountId: ROBIN,
        name: 'Robin',
        email: 'robin@example.com',
        addedAt: 1
      }
    ],
    telegramBots: [{ telegramBotId: '7001', botUsername: 'sample_bot', ownerTelegramUserId: '1' }],
    larkApps: [{ appId: 'cli_sample', region: 'lark' }]
  }
  installForkQueuedSenderAccess(() => [bot])
  rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  return { current: rig, working: await rig.workingSend() }
}

/** A message sent while the agent works, with the fields the host writes on it. */
async function waits(current: QueuedMessageTestRig, text: string, host: HostFields) {
  const body = { ...hostTestMessage(text), ...host }
  const fields = { body: agentSessionMessagePayload(body), delivery: 'queue-if-active' as const }
  const sent = await current.host.send(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
    ...fields,
    body,
    ...(host.typedBy ? { userSend: true as const } : { personsMessage: true as const })
  })
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error(`expected ${text} to wait, got ${JSON.stringify(sent)}`)
  }
  return sent.value.queued.messageId
}

const reached = (current: QueuedMessageTestRig, text: string) =>
  current.dispatch.mock.calls.some(([input]) => JSON.stringify(input.body).includes(text))

const from = (
  source: 'telegram' | 'lark',
  role: 'owner' | 'member',
  userId = source === 'telegram' ? '42' : 'ou_robin'
): HostFields => ({
  origin: 'connector',
  asker: {
    source,
    userId,
    name: role === 'owner' ? 'Olive' : 'Robin',
    role,
    place: { kind: 'direct_message', id: source === 'lark' ? 'oc_team' : '@sample_bot' }
  },
  connectorConversation: {
    source,
    externalId: source === 'telegram' ? TELEGRAM_CHAT : LARK_CHAT
  }
})

/** As a call over the teammate's own share device is stamped. */
const teammate = (): HostFields => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a call with only what the stamp reads
  typedBy: typedByOf({
    caller: { kind: 'paired-device', deviceId: 'dev-robin' },
    callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: ROBIN },
    deviceSelf: { orcaAccount: () => ({ id: ROBIN, name: 'Robin' }) },
    runtime: withFlatParts({
      pairedDeviceAccount: () => ({ id: ROBIN, name: 'Robin' }),
      getConnectorCloud: () => ({ signedInAccount: () => ({ id: 'acct-olive' }) })
    })
  } as unknown as Parameters<typeof typedByOf>[0])!
})

/** What the chat says of a message it kept unsent. */
const reasonOf = async (current: QueuedMessageTestRig, messageId: string) =>
  (await current.handoff(messageId))?.reason

it.each([
  ['Telegram', () => from('telegram', 'member'), () => void (bot.members = [])],
  ['Lark', () => from('lark', 'member'), () => void (bot.members = [])],
  ['a shared bot', teammate, () => void (bot.shares = [])]
])(
  'does not run the message a person sent through %s once they are removed, says why, and goes on',
  async (_where, sender, remove) => {
    const { current, working } = await busyChat()
    const removed = await waits(current, 'FROM ROBIN', sender())
    await waits(current, 'FROM OLIVE', from('telegram', 'owner', '1'))
    remove()
    await current.settleAccepted(working, 'done')
    await eventually(async () => {
      expect(await reasonOf(current, removed)).toContain(
        'Robin no longer has access to this bot, so it was not sent'
      )
    })
    await eventually(() => expect(reached(current, 'FROM OLIVE')).toBe(true))
    expect(reached(current, 'FROM ROBIN')).toBe(false)
  }
)

it.each([
  ['Telegram', () => from('telegram', 'member')],
  ['Lark', () => from('lark', 'member')],
  ['a shared bot', teammate]
])('runs the message of a person who still has access through %s', async (_where, sender) => {
  const { current, working } = await busyChat()
  await waits(current, 'FROM ROBIN', sender())
  await current.settleAccepted(working, 'done')
  await eventually(() => expect(reached(current, 'FROM ROBIN')).toBe(true))
})

it("never drops the owner's message, on any link state", async () => {
  const { current, working } = await busyChat()
  await waits(current, 'FROM OLIVE', from('telegram', 'owner', '1'))
  bot = { ...bot, members: [], shares: [], telegramBots: [], larkApps: [] }
  await current.settleAccepted(working, 'done')
  await eventually(() => expect(reached(current, 'FROM OLIVE')).toBe(true))
})

it("does not carry a removed person's unsent message in the next one's turn", async () => {
  const { current } = await busyChat()
  const card = {
    card: {
      messageId: 'm1',
      fingerprint: 'f1',
      state: 'returned',
      returnedRejection: { kind: 'notSignedIn' },
      body: { ...hostTestMessage('FROM ROBIN'), ...from('telegram', 'member') }
    },
    editHeld: false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat with only what the carry reads
  const chat = {
    deps: { store: current.store },
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [card] } } })
  } as unknown as Parameters<typeof readCarriedMessages>[0]
  const carried = async () =>
    (
      await readCarriedMessages(
        chat,
        { sessionId: SESSION, source: 'telegram', externalId: TELEGRAM_CHAT },
        undefined,
        0
      )
    ).cards.length
  expect(await carried()).toBe(1)
  bot.members = []
  expect(await carried()).toBe(0)
})
