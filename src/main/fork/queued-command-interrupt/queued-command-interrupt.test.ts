// Fork BAD-2318: Interrupt & send on a queued /compact stops the turn it was drawn for, and only that
// one. The real host and Claude adapter over a scripted CLI.
import { afterEach, expect, it } from 'vitest'
import { forkCommandInterruptTurnId } from '#shared/fork/queued-command-interrupt'
import { queuedMessageCardSendNowAction } from '#shared/agent-session/view/queued-message-send-now-action'
import {
  projectQueuedMessageCards,
  queuedMessageCardOffersSend
} from '#shared/agent-session/view/structured-agent-session-queued-cards'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { QUEUED_RIG_CALLER } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createClaudeOpenTurnChat } from '../plan-mode/claude-open-turn-chat.test-fixture'

type Chat = Awaited<ReturnType<typeof createClaudeOpenTurnChat>>
let chat: Chat | undefined
afterEach(async () => {
  await chat?.rig.dispose()
  chat = undefined
})

const activeTurn = async (current: Chat) =>
  (await current.rig.host.currentWork(SESSION))?.activeTurnId() ?? null

async function openTurn(): Promise<{ current: Chat; turnId: string }> {
  const current = await createClaudeOpenTurnChat('acceptEdits')
  chat = current
  const sent = current.rig.send('work')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () => expect(await activeTurn(current)).toBeTruthy())
  await eventually(async () =>
    expect((await current.rig.submission(sent.id))?.dispatchState).toBe('accepted')
  )
  return { current, turnId: (await activeTurn(current))! }
}

async function queueCompact(current: Chat): Promise<void> {
  const fields = { command: 'compact', delivery: 'queue-if-active' } as const
  expect(
    await current.rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: current.rig.envelope(
        fields,
        'agentSession.conversationCommand',
        hostTestOperationId()
      ),
      ...fields,
      userSend: true
    })
  ).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
}

/** The cards a client draws while `turnId` runs, on a host that does or does not take the action. */
async function cards(current: Chat, turnId: string, hostTakesIt = true) {
  const page = await current.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  return projectQueuedMessageCards(page.ok ? page.page.queuedMessages : [], [], {
    agentWorking: true,
    chatAgent: 'claude',
    commandInterruptTurnId: forkCommandInterruptTurnId(hostTakesIt, turnId)
  })
}

async function sendNow(current: Chat, messageId: string, interruptsTurnId?: string) {
  const fields = { messageId, ...(interruptsTurnId ? { interruptsTurnId } : {}) }
  return current.rig.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
    envelope: current.rig.envelope(fields, 'agentSession.queuedMessageSend', hostTestOperationId()),
    ...fields
  })
}

const readTexts = (current: Chat) => current.read.map(({ text }) => text)

it('stops the running turn and compacts', async () => {
  const { current, turnId } = await openTurn()
  await queueCompact(current)
  const [card] = await cards(current, turnId)
  expect(queuedMessageCardOffersSend(card!, true)).toBe(true)
  expect(queuedMessageCardSendNowAction(card!, true, false)).toBe('interrupt')
  const [onOlderHost] = await cards(current, turnId, false)
  expect(queuedMessageCardOffersSend(onOlderHost!, true)).toBe(false)

  // An older client's Send names no turn.
  expect(await sendNow(current, card!.messageId)).toMatchObject({ ok: false })
  expect(readTexts(current)).toEqual(['work'])

  expect(await sendNow(current, card!.messageId, card!.interruptsTurnId)).toMatchObject({
    ok: true
  })
  await eventually(() =>
    expect(current.read.at(-1)).toMatchObject({ text: '/compact', joined: false })
  )
})

it('never stops a turn other than the one it was offered for', async () => {
  const { current } = await openTurn()
  await queueCompact(current)
  const [card] = await cards(current, 'turn-before')
  expect(await sendNow(current, card!.messageId, card!.interruptsTurnId)).toMatchObject({
    ok: false
  })
  expect(await activeTurn(current)).toBeTruthy()
  expect(readTexts(current)).toEqual(['work'])

  current.finish()
  await eventually(() => expect(readTexts(current)).toEqual(['work', '/compact']))
})

it('just runs the command when the turn has ended meanwhile', async () => {
  const { current, turnId } = await openTurn()
  await queueCompact(current)
  const [card] = await cards(current, turnId)
  current.finish()
  const answer = sendNow(current, card!.messageId, card!.interruptsTurnId)
  await eventually(() => expect(readTexts(current)).toEqual(['work', '/compact']))
  expect(await answer).toMatchObject({ ok: true })
})

it('keeps the order when other messages are ahead of it', async () => {
  const { current, turnId } = await openTurn()
  await current.rig.send('first', 'queue-if-active').result
  await queueCompact(current)
  const compact = (await cards(current, turnId)).at(-1)!
  expect(compact.command).toBe(true)
  expect(queuedMessageCardOffersSend(compact, true)).toBe(false)
  expect(await sendNow(current, compact.messageId, turnId)).toMatchObject({ ok: false })
  expect(await activeTurn(current)).toBe(turnId)
  expect(readTexts(current)).toEqual(['work'])
})
