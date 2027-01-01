// BAD-2357: what Claude reads of a prompt and of another agent's mail that hold control characters.
// The real host, journal and Claude adapter over a scripted CLI that echoes each message back.
import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createClaudeOpenTurnChat } from '../plan-mode/claude-open-turn-chat.test-fixture'

type Chat = Awaited<ReturnType<typeof createClaudeOpenTurnChat>>
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'run:one', dispatchId: null, messages: [] }
}
let chat: Chat | undefined
afterEach(async () => {
  await chat?.rig.dispose()
  chat = undefined
})

/** The fixture keeps a message's text as JSON wrote it. */
const asJson = (text: string) => JSON.stringify(text).slice(1, -1)

async function saidAndRead(text: string, from?: AgentMessageSource) {
  const current = await createClaudeOpenTurnChat('acceptEdits')
  chat = current
  const sent = current.rig.send(text, undefined, from ? { internal: true, from } : {})
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.rig.submission(sent.id))?.dispatchState).toBe('accepted')
  )
  current.finish()
  await current.rig.host.flushStreamedEvents(SESSION)
  const page = await current.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  const shown = (page.ok ? page.page.items : []).flatMap(({ body }) =>
    body.kind === 'message' && body.role === 'user' ? [body.blocks] : []
  )
  return { read: current.read.map((message) => message.text), shown }
}

const ODD = 'log: a\u0000b\u007Fc\u001B[31md\u0001'
const READ = 'log: a\u2400b\u2421c\u241B[31md\u2401'

it.each([
  ['a prompt', undefined],
  ['mail', MAIL]
])(
  'shows Claude the control characters of %s as symbols, and the chat as written',
  async (_, from) => {
    const { read, shown } = await saidAndRead(ODD, from)
    expect(read).toEqual([asJson(READ)])
    expect(shown).toMatchObject([[{ type: 'text', text: ODD }]])
  }
)

it('leaves line breaks, tabs, emoji and other languages as they are', async () => {
  const text =
    'a\tb\nc\r\nd \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u0633\u0644\u0627\u0645 \u65E5\u672C\u8A9E e\u0301'
  expect((await saidAndRead(text)).read).toEqual([asJson(text)])
})
