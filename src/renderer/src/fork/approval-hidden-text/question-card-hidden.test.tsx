// @vitest-environment happy-dom
// BAD-1924: the desktop question card (an agent's question or an MCP server's form) and the terminal
// ask card draw hidden and direction characters as [U+XXXX] marks; a pick still sends the option id.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalQuestion } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatStructuredQuestionCard } from '../../components/native-chat/prompts/NativeChatStructuredQuestionCard'
import { NativeChatTerminalQuestionCard } from '../../components/native-chat/prompts/NativeChatTerminalQuestionCard'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  container.setAttribute('data-native-chat-root', 'true')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const FORM: AgentJournalQuestion = {
  id: 'field-1',
  question: 'Share the file notes‮txt.sh with the server?',
  multiSelect: false,
  options: [
    { id: 'yes', label: 'Share​ it', description: 'Sends⁧ it' },
    { id: 'no', label: 'Keep it' }
  ]
}

it('marks the question and its options, and a pick sends the option id', () => {
  const onAnswer = vi.fn()
  act(() =>
    root.render(
      <TooltipProvider>
        <NativeChatStructuredQuestionCard
          questions={[FORM]}
          onAnswer={onAnswer}
          onCancel={() => {}}
        />
      </TooltipProvider>
    )
  )
  const text = container.textContent ?? ''
  expect(text).toContain('notes[U+202E]txt.sh')
  expect(text).toContain('Share[U+200B] it')
  expect(text).toContain('Sends[U+2067] it')
  expect(text).not.toMatch(/[‮​⁧]/u)
  act(() => container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[0]!.click())
  act(() => vi.runAllTimers())
  expect(onAnswer).toHaveBeenCalledWith({
    kind: 'answers',
    answers: [{ questionId: 'field-1', optionIds: ['yes'] }]
  })
})

it('marks a terminal ask, and leaves plain text as written', () => {
  act(() =>
    root.render(
      <NativeChatTerminalQuestionCard
        prompt={{
          questions: [
            {
              question: 'Run the deploy‮ now?',
              multiSelect: false,
              options: [{ label: 'Yes​' }, { label: 'Not yet' }]
            }
          ]
        }}
      />
    )
  )
  const text = container.textContent ?? ''
  expect(text).toContain('Run the deploy[U+202E] now?')
  expect(text).toContain('Yes[U+200B]')
  expect(text).toContain('Not yet')
  expect(text).not.toMatch(/[‮​]/u)
})
