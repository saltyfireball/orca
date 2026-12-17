// BAD-1924: the phone's terminal ask card and its prompt card's question draw hidden and direction
// characters as [U+XXXX] marks, as its approval card does (BAD-1856); plain words are unchanged.
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskPrompt } from '../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { forkAskPromptShown } from '../../../../src/shared/fork/question-visible-text'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    flatten: (s: unknown) => s
  },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock(
  '../../session/native-chat/transcript/message-content/MobileNativeChatQuestionText',
  () => ({
    MobileNativeChatQuestionText: ({ content }: { content: string }) => content
  })
)

import { MobileNativeChatTerminalAsk } from '../../session/native-chat/input/prompts/MobileNativeChatTerminalAsk'

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

/** Every string the card renders, the mocked question text included. */
const words = (): string => {
  const out: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      out.push(node)
    } else if (Array.isArray(node)) {
      node.forEach(walk)
    } else if (node && typeof node === 'object' && 'children' in node) {
      walk((node as { children: unknown }).children)
    }
  }
  walk(renderer!.toJSON())
  return out.join('|')
}

describe("the phone's question cards mark hidden characters (BAD-1924)", () => {
  it('marks a terminal ask and leaves plain words as written', () => {
    const prompt: AskPrompt = {
      questions: [
        {
          question: 'Run the deploy‮ now?',
          multiSelect: false,
          options: [{ label: 'Yes​' }, { label: 'Not yet' }]
        }
      ]
    }
    act(() => {
      renderer = create(
        <MobileNativeChatTerminalAsk prompt={prompt} onAnswerInTerminal={() => {}} />
      )
    })
    const text = words()
    expect(text).toContain('Run the deploy[U+202E] now?')
    expect(text).toContain('Yes[U+200B]')
    expect(text).toContain('Not yet')
    expect(text).not.toMatch(/[‮​]/u)
  })

  it('hands the prompt card a marked copy and keeps the asked prompt for the answer', () => {
    const ask: AskPrompt = {
      questions: [{ question: 'Keep⁦ it?', multiSelect: false, options: [{ label: 'Keep' }] }]
    }
    const shown = forkAskPromptShown(ask)
    expect(shown.questions[0]?.question).toBe('Keep[U+2066] it?')
    expect(ask.questions[0]?.question).toBe('Keep⁦ it?')
    const plain: AskPrompt = {
      questions: [{ question: 'Keep it?', multiSelect: false, options: [] }]
    }
    expect(forkAskPromptShown(plain)).toBe(plain)
  })
})
