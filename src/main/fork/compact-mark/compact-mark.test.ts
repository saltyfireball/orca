import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { selectStructuredAgentContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { summarizeContextUsage } from '#shared/native-chat/native-chat-context-usage-summary'
import { bindClaudeContextUsageCapture } from '../../claude/context-usage/claude-context-usage'
import { createClaudeJournalTranslator } from '../../claude/structured/journal/claude-structured-journal-translation'
import { openStopJournal } from '../../native-chat/agent-session-journal/stops/journal-stop-writer.test-fixture'

type ContextAnswer = Awaited<
  ReturnType<Parameters<typeof bindClaudeContextUsageCapture>[0]['getContextUsage']>
>

let chat: ReturnType<typeof openChat>

function openChat() {
  const journal = openStopJournal()
  const translator = createClaudeJournalTranslator({ sink: journal.sink })
  let answer: Record<string, unknown> = {}
  bindClaudeContextUsageCapture(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer is read as unknown.
    { getContextUsage: async () => answer as unknown as ContextAnswer },
    translator,
    {}
  )
  const send = (message: Record<string, unknown>, startsTurn?: true) =>
    translator.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt: 1_700_000_000_000,
      message: { session_id: 'claude-session-1', parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  return {
    answers: (fields: Record<string, unknown>) => {
      answer = { model: 'claude-example', categories: [], ...fields }
    },
    ask: (turn: string) =>
      send(
        {
          type: 'user',
          uuid: turn,
          message: { role: 'user', content: [{ type: 'text', text: turn }] }
        },
        true
      ),
    reply: (uuid: string, tokens: number) =>
      send({
        type: 'assistant',
        uuid,
        message: {
          role: 'assistant',
          model: 'claude-example',
          content: [{ type: 'text', text: uuid }],
          usage: { input_tokens: tokens, output_tokens: 0 }
        }
      }),
    end: async (uuid: string) => {
      send({ type: 'result', subtype: 'success', uuid, is_error: false, num_turns: 1, result: '' })
      await vi.waitFor(() => expect(meter()?.estimated).toBe(false))
    },
    items: journal.items,
    close: () => {
      translator.dispose()
      journal.close()
    }
  }
}

/** The meter's numbers, read from the saved chat as a window reads them. */
function meter() {
  const usage = selectStructuredAgentContextUsage(chat.items())
  return usage ? summarizeContextUsage(usage) : null
}

beforeEach(() => {
  chat = openChat()
})
afterEach(() => chat.close())

// The three answers are what Claude Code 2.1.356 gives with a smaller window, and with it off.
const SMALLER = {
  totalTokens: 60_000,
  rawMaxTokens: 120_000,
  percentage: 50,
  isAutoCompactEnabled: true,
  autoCompactThreshold: 87_000
}

it('keeps the point where Claude compacts through the next turn, whose counts are estimates', async () => {
  chat.answers(SMALLER)
  chat.ask('first')
  chat.reply('one', 60_000)
  await chat.end('first-end')
  expect(meter()).toMatchObject({
    percentage: 50,
    autoCompact: { atTokens: 87_000, leftTokens: 27_000, percentage: 72.5 }
  })

  chat.ask('second')
  chat.reply('two', 80_000)
  expect(meter()).toMatchObject({
    estimated: true,
    autoCompact: { atTokens: 87_000, leftTokens: 7_000 }
  })
  chat.reply('three', 90_000)
  expect(meter()?.autoCompact?.leftTokens).toBe(0)
})

it('marks nothing with auto-compact off, or when Claude names no point', async () => {
  chat.answers(SMALLER)
  chat.ask('first')
  chat.reply('one', 60_000)
  await chat.end('first-end')
  chat.answers({ ...SMALLER, isAutoCompactEnabled: false })
  chat.ask('second')
  chat.reply('two', 61_000)
  await chat.end('second-end')
  expect(meter()).toMatchObject({ percentage: 50 })
  expect(meter()?.autoCompact).toBeUndefined()

  chat.answers({ ...SMALLER, autoCompactThreshold: undefined })
  chat.ask('third')
  chat.reply('three', 62_000)
  await chat.end('third-end')
  expect(meter()?.autoCompact).toBeUndefined()
})
