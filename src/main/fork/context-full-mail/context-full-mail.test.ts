// BAD-2361: other agents' mail waits behind a full context, and goes once when the chat has room
// again. The real host, journal and Claude adapter over a scripted CLI, which reports a full context
// as Claude Code does, and the real mail gate's words for the sender.
import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { QUEUED_RIG_CALLER } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  chatMailHold,
  describeMailboxDeliveryHold
} from '../../runtime/orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { readStructuredMailAdmitFacts } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { createClaudeOpenTurnChat } from '../plan-mode/claude-open-turn-chat.test-fixture'

type Chat = Awaited<ReturnType<typeof createClaudeOpenTurnChat>>
type Owed = 'owed' | 'unavailable'
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'run:one', dispatchId: null, messages: [] }
}
const FULL = { is_error: true, result: 'Prompt is too long' }

let chat: Chat | undefined
/** What the mail's owner answers: `unavailable` while Pause all holds the chat's mail. */
let owed: Owed = 'owed'
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await chat?.rig.dispose()
  chat = undefined
  owed = 'owed'
})

const texts = (current: Chat) => current.read.map(({ text }) => text)
const settled = (current: Chat) =>
  eventually(async () => {
    await current.rig.host.flushStreamedEvents(SESSION)
    expect((await current.rig.host.currentWork(SESSION))?.working()).toBe(false)
  })

/** A chat whose last turn ended with `result`, after Claude's own compaction failed or not. */
async function endedChat(result: Record<string, unknown>, compactError?: string): Promise<Chat> {
  const current = await createClaudeOpenTurnChat('acceptEdits', {
    hostDeps: { queuedAgentMessageOwed: () => owed }
  })
  chat = current
  setStructuredAgentSessionHost(current.rig.host)
  const sent = current.rig.send('work')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.rig.submission(sent.id))?.dispatchState).toBe('accepted')
  )
  if (compactError) {
    current.emit({
      type: 'system',
      subtype: 'status',
      status: null,
      compact_result: 'failed',
      compact_error: compactError,
      uuid: 'compact-failed'
    })
  }
  current.finish(false, result)
  await settled(current)
  return current
}

const mail = async (current: Chat, text: string) => {
  const sent = await current.rig.send(text, 'queue-if-active', { internal: true, from: MAIL })
    .result
  expect(sent).toMatchObject({ ok: true })
  return sent.ok && 'queued' in sent.value ? 'queued' : 'sent'
}

const receipt = async () => {
  const facts = await readStructuredMailAdmitFacts(SESSION)
  const hold = facts && chatMailHold(facts)
  return hold ? describeMailboxDeliveryHold('the reviewer', hold) : null
}

async function command(current: Chat, name: 'compact' | 'clear') {
  const fields =
    name === 'clear' ? { command: name } : { command: name, delivery: 'queue-if-active' as const }
  return current.rig.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: current.rig.envelope(
      fields,
      'agentSession.conversationCommand',
      hostTestOperationId()
    ),
    ...fields,
    userSend: true
  })
}

async function compact(current: Chat, works: boolean) {
  const before = current.read.length
  expect(await command(current, 'compact')).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current).slice(before)).toEqual(['/compact']))
  current.emit(
    works
      ? {
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { trigger: 'manual', pre_tokens: 200_000 },
          uuid: `boundary-${before}`
        }
      : {
          type: 'system',
          subtype: 'status',
          status: null,
          compact_result: 'failed',
          compact_error: 'exhausted',
          uuid: `compact-failed-${before}`
        }
  )
  current.finish()
}

it('keeps mail queued behind a full context, and gives it once after a compact that works', async () => {
  const current = await endedChat(FULL, 'exhausted')
  expect(await mail(current, 'build is green')).toBe('queued')
  await settled(current)
  expect(texts(current)).toEqual(['work'])
  expect(await receipt()).toMatch(/^Queued\. the reviewer's chat has a full context; /)

  await compact(current, false)
  await settled(current)
  expect(texts(current)).toEqual(['work', '/compact'])

  await compact(current, true)
  await eventually(() =>
    expect(texts(current)).toEqual(['work', '/compact', '/compact', 'build is green'])
  )
  current.finish()
  await settled(current)
  expect(texts(current)).toHaveLength(4)
  expect(await receipt()).toBeNull()
})

it('still holds after the compact while Pause all does', async () => {
  const current = await endedChat(FULL, 'exhausted')
  expect(await mail(current, 'build is green')).toBe('queued')
  owed = 'unavailable'
  await compact(current, true)
  await settled(current)
  expect(texts(current)).toEqual(['work', '/compact'])
  owed = 'owed'
  current.rig.host.queued.refresh(SESSION)
  await eventually(() => expect(texts(current)).toEqual(['work', '/compact', 'build is green']))
})

it('runs mail as the next turn after any other failed turn', async () => {
  const current = await endedChat({ is_error: true, result: 'API Error: 529 Overloaded' })
  expect(await receipt()).toBeNull()
  expect(await mail(current, 'build is green')).toBe('sent')
  await eventually(() => expect(texts(current)).toEqual(['work', 'build is green']))
})

it('gives the mail once after a clear', async () => {
  const current = await endedChat(FULL, 'exhausted')
  expect(await mail(current, 'build is green')).toBe('queued')
  expect(await command(current, 'clear')).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toEqual(['work', 'build is green']))
  current.finish()
  await settled(current)
  expect(texts(current)).toHaveLength(2)
})
