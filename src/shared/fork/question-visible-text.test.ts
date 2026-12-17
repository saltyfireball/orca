// BAD-1924: question cards and an MCP server's form fields draw hidden and direction characters as
// [U+XXXX] marks, as approval cards do (BAD-1856); plain text is the same object, a field's initial
// value is untouched, and an answer still names the option by its id.
import { describe, expect, it } from 'vitest'
import type { AgentJournalQuestion } from '../agent-session/journal/agent-session-journal-types'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../native-chat/input/questions/structured-agent-question-card'
import { forkAskPromptShown, forkAskQuestionShown } from './question-visible-text'

const HIDDEN: AgentJournalQuestion = {
  id: 'q1',
  question: 'Keep the file notes‮txt.sh?',
  header: 'Clean​up',
  multiSelect: false,
  options: [
    { id: 'keep', label: 'Keep⁦ it', description: 'Leaves\u0007 it' },
    { id: 'drop', label: 'Drop it', preview: 'rm notes\u{E0041}' }
  ],
  freeTextQuestionId: 'q1-other',
  freeTextInput: { placeholder: 'Your‭ name', initialValue: 'a​b' }
}

describe('question cards mark hidden characters (BAD-1924)', () => {
  it('marks the question, header, labels, descriptions, previews and a field placeholder', () => {
    const card = structuredQuestionCard([HIDDEN])
    const [shown] = card.prompt.questions
    expect(shown).toMatchObject({
      question: 'Keep the file notes[U+202E]txt.sh?',
      header: 'Clean[U+200B]up',
      options: [
        { label: 'Keep[U+2066] it', description: 'Leaves[U+0007] it' },
        { label: 'Drop it', preview: 'rm notes[U+E0041]' }
      ]
    })
    // oxlint-disable-next-line no-control-regex -- the bell character is one of the marked ones
    expect(JSON.stringify(card.prompt)).not.toMatch(/[‮​⁦\u0007]/u)
    expect(card.freeTextInputs[0]).toEqual({
      placeholder: 'Your[U+202D] name',
      initialValue: 'a​b'
    })
  })

  it('answers by the option id, and leaves the question itself unchanged', () => {
    const before = JSON.stringify(HIDDEN)
    expect(structuredQuestionAnswers([HIDDEN], [{ indices: [0] }])).toEqual([
      { questionId: 'q1', optionIds: ['keep'] }
    ])
    expect(JSON.stringify(HIDDEN)).toBe(before)
  })

  it('keeps plain text, right-to-left text and emoji as written, as the same object', () => {
    const prompt = {
      questions: [
        {
          question: 'Which branch? שלום‏.',
          multiSelect: false,
          options: [{ label: 'main' }, { label: 'family \u{1F468}‍\u{1F469}' }]
        }
      ]
    }
    expect(forkAskPromptShown(prompt)).toBe(prompt)
    expect(forkAskQuestionShown(prompt.questions[0]!)).toBe(prompt.questions[0])
    const hidden = { questions: [{ question: 'Go‮?', multiSelect: false, options: [] }] }
    expect(forkAskPromptShown(hidden)).toBe(forkAskPromptShown(hidden))
  })
})
