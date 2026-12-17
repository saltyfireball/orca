// BAD-1924: a question a chat app receives (Slack, Telegram, Feishu or Lark, iMessage) draws hidden
// and direction characters as [U+XXXX] marks in its words, header, options and the text of one only
// Orca answers; plain words are unchanged, and the journal item is untouched.
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import type { ConversationChat } from '../../external-conversations/external-conversation-chat'
import { pendingChatPrompt } from '../../external-conversations/external-conversation-chat-prompts'

const link = {
  source: 'telegram',
  externalId: '900001:dm',
  sessionId: 's1',
  agent: 'claude',
  paneKey: 'pane-1',
  bot: { kind: 'bot', botId: 'bot-1' },
  place: 'Telegram DM',
  createdAt: 1
} as ExternalConversationLink

function item(
  questions: { question: string; header?: string; options: { label: string }[] }[]
): AgentJournalRenderItem {
  return {
    itemId: 'q-item',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'question',
      questions: questions.map((q, n) => ({
        id: `q${n}`,
        multiSelect: false,
        ...q,
        options: q.options.map((o, i) => ({ id: `o${i}`, ...o })),
        ...(q.options.length === 0 ? { freeTextQuestionId: `q${n}-text` } : {})
      })),
      resolution: { state: 'pending', answers: null, resolvedBy: null, resolvedAt: null }
    }
  } as unknown as AgentJournalRenderItem
}

const promptOf = (prompt: AgentJournalRenderItem) =>
  pendingChatPrompt(
    { publishedWork: () => ({ actionablePrompts: [prompt] }) } as unknown as ConversationChat,
    link
  )

describe("a chat app's question marks hidden characters (BAD-1924)", () => {
  it('marks the question, header and options of a button question', () => {
    const asked = item([
      {
        question: 'Ship notes‮txt.sh?',
        header: 'Re​lease',
        options: [{ label: 'Ship⁦' }, { label: 'Wait' }]
      }
    ])
    const before = JSON.stringify(asked)
    expect(promptOf(asked)).toMatchObject({
      kind: 'question',
      question: 'Ship notes[U+202E]txt.sh?',
      header: 'Re[U+200B]lease',
      options: [
        { id: '1', label: 'Ship[U+2066]' },
        { id: '2', label: 'Wait' }
      ]
    })
    expect(JSON.stringify(asked)).toBe(before)
  })

  it('marks the text of a question only Orca answers, and keeps plain words', () => {
    const asked = item([
      { question: 'Name​ it?', options: [] },
      { question: 'Which one?', options: [{ label: 'A' }] }
    ])
    expect(promptOf(asked)).toMatchObject({
      kind: 'unsupported',
      text: expect.stringContaining('Name[U+200B] it?')
    })
    expect(
      promptOf(item([{ question: 'Which branch?', options: [{ label: 'main' }] }]))
    ).toMatchObject({
      question: 'Which branch?',
      options: [{ label: 'main' }]
    })
  })
})
