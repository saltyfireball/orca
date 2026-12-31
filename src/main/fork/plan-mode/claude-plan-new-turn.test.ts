// BAD-2317: a message sent under Plan never joins a Claude turn that can still write. The real host
// and Claude adapter over a scripted CLI that records the mode each message ran in.
import { afterEach, expect, it } from 'vitest'
import { projectQueuedMessageCards } from '../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageCardSendNowAction } from '../../../shared/agent-session/view/queued-message-send-now-action'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { QUEUED_RIG_CALLER } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createClaudeOpenTurnChat } from './claude-open-turn-chat.test-fixture'

type Chat = Awaited<ReturnType<typeof createClaudeOpenTurnChat>>
let chat: Chat | undefined
afterEach(async () => {
  await chat?.rig.dispose()
  chat = undefined
})

const PLAN = { carried: { interactionMode: 'plan' } } as const
const EDIT = { carried: { interactionMode: 'default' } } as const

async function openTurn(mode: 'acceptEdits' | 'plan'): Promise<Chat> {
  const current = await createClaudeOpenTurnChat(mode)
  chat = current
  const sent = current.rig.send('work', undefined, mode === 'plan' ? PLAN : EDIT)
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await (await current.rig.host.currentWork(SESSION))?.activeTurnId()).toBeTruthy()
  )
  await eventually(async () =>
    expect((await current.rig.submission(sent.id))?.dispatchState).toBe('accepted')
  )
  return current
}

async function published(current: Chat) {
  const page = await current.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok ? (page.page.queuedMessages ?? []) : []
}

const cardsAsDrawn = async (current: Chat) =>
  projectQueuedMessageCards(await published(current), [], {
    agentWorking: true,
    chatAgent: 'claude',
    steersInTranscript: true
  })

async function sendNow(current: Chat, messageId: string, interruptsTurn?: true) {
  const fields = { messageId, ...(interruptsTurn ? { interruptsTurn } : {}) }
  return current.rig.host.queued.queuedMessageSend(QUEUED_RIG_CALLER, {
    envelope: current.rig.envelope(fields, 'agentSession.queuedMessageSend', hostTestOperationId()),
    ...fields
  })
}

it('waits for the next turn, in Plan, when steered into a turn that can write', async () => {
  const current = await openTurn('acceptEdits')
  const steer = await current.rig.send('plan it', undefined, PLAN).result
  expect(steer).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
  const [card] = await cardsAsDrawn(current)
  expect(card).toMatchObject({ waitsForPlanTurn: true, hold: 'turn' })
  expect(queuedMessageCardSendNowAction(card!, true, false)).toBe('interrupt')
  expect(current.read.map(({ text }) => text)).toEqual(['work'])

  current.finish()
  await eventually(() =>
    expect(current.read.at(-1)).toEqual({ text: 'plan it', mode: 'plan', joined: false })
  )
})

it('keeps a queued Plan card waiting on an older client’s Steer, and interrupts for Interrupt & send', async () => {
  const current = await openTurn('acceptEdits')
  await current.rig.send('plan it', 'queue-if-active', PLAN).result
  const { messageId } = (await published(current))[0]!

  expect(await sendNow(current, messageId)).toMatchObject({ ok: false })
  expect(current.read).toHaveLength(1)
  expect(await published(current)).toMatchObject([{ messageId, waitsForPlanTurn: true }])

  expect(await sendNow(current, messageId, true)).toMatchObject({ ok: true })
  await eventually(() =>
    expect(current.read.at(-1)).toEqual({ text: 'plan it', mode: 'plan', joined: false })
  )
})

it('still steers into a turn already in Plan, and an ordinary message into one that writes', async () => {
  const planning = await openTurn('plan')
  await planning.rig.send('also this', undefined, PLAN).result
  await eventually(() =>
    expect(planning.read.at(-1)).toEqual({ text: 'also this', mode: 'plan', joined: true })
  )
  await planning.rig.dispose()

  const writing = await openTurn('acceptEdits')
  await writing.rig.send('and that', undefined, EDIT).result
  await eventually(() =>
    expect(writing.read.at(-1)).toEqual({ text: 'and that', mode: 'acceptEdits', joined: true })
  )
})
