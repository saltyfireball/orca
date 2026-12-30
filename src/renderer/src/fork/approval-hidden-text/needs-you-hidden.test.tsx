// @vitest-environment happy-dom
// BAD-1965: the desktop Needs you ask draws hidden and direction characters as [U+XXXX] marks: the
// answer line under a question, an answered line folded on the waiting ask, the open question's line
// and reply rows, and in the item's Activity the folded Answered line, an answer's words and its
// Replying to line. Display only: a pick still sends the reply's own words.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { botItemQuestionShape } from '../../../../shared/bots/items/bot-item-ask'
import type { BotItemEvent } from '../../../../shared/bots/items/bot-items'
import { BotItemFoldedLine } from '../../components/bots/items/questions/BotItemFoldedAnswer'
import { BotItemQuestionLines } from '../../components/bots/items/questions/BotItemQuestionLines'
import { BotItemQuickReplyRows } from '../../components/bots/items/questions/BotItemQuickReplyRows'
import { BotItemAnswerLine } from '../../components/bots/items/questions/BotItemQuestionStep'
import { BotItemActivityList } from '../../components/bots/items/activity/BotItemActivityList'
import {
  BotItemReplyingTo,
  type BotItemReplyMark
} from '../../components/bots/items/comments/BotItemReplyingTo'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../shared/bots/items/bot-item.test-fixture'
import { fixtureCos } from '../../component-fixtures/fixture-bot-panel'

afterEach(cleanup)

// A right-to-left override that reverses "hs.txt" and a zero-width space inside a word.
const QUESTION = 'Run the file notes\u202Etxt.sh now?'
const LABEL = 'Ship\u200B it'

it('marks the question and the answer on an answer line, plain or Markdown', () => {
  const plain = render(<BotItemAnswerLine question={QUESTION} words={LABEL} />)
  expect(plain.container.textContent).toBe(
    'Run the file notes[U+202E]txt.sh now? \u2192 Ship[U+200B] it'
  )
  plain.unmount()
  const markdown = render(<BotItemAnswerLine question={QUESTION} words={LABEL} markdown />)
  expect(markdown.container.textContent).toContain('[U+202E]')
  expect(markdown.container.textContent).toContain('Ship[U+200B] it')
  expect(markdown.container.textContent).not.toMatch(/[\u200B\u202E]/)
})

it('marks the line a saved answer draws under its question', () => {
  const shape = botItemQuestionShape({
    text: QUESTION,
    ask: { questions: [{ prompt: QUESTION, options: [{ label: LABEL }] }] }
  })
  const answer: BotItemEvent = {
    id: 'a1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: LABEL, answers: 'q1' },
    at: 1
  }
  const { container } = render(
    <BotItemQuestionLines shape={shape} askId="q1" waiting={false} answers={[answer]} />
  )
  expect(container.textContent).toContain('notes[U+202E]txt.sh now? \u2192')
  expect(container.textContent).toContain('Ship[U+200B] it')
  expect(container.textContent).not.toMatch(/[\u200B\u202E]/)
})

it('marks a folded answered line, its title included', () => {
  const { container } = render(<BotItemFoldedLine question={QUESTION} answer={LABEL} />)
  expect(container.textContent).toContain('[U+202E]')
  expect(container.textContent).toContain('Ship[U+200B] it')
  const title = container.querySelector('[title]')?.getAttribute('title') ?? ''
  expect(title).not.toMatch(/[\u200B\u202E]/)
})

it("marks the open question's reply rows, and a pick sends the reply's own words", () => {
  const onPick = vi.fn()
  const { container, getByText } = render(
    <BotItemQuickReplyRows
      question={QUESTION}
      quickReplies={[
        { label: LABEL, detail: 'Deploys\u202E now', recommended: false },
        { label: 'Wait', recommended: false }
      ]}
      onPick={onPick}
      onOther={() => {}}
      onAnswerInBox={() => {}}
    />,
    { wrapper: TooltipProvider }
  )
  expect(container.textContent).toContain('Ship[U+200B] it')
  expect(container.textContent).toContain('Deploys[U+202E] now')
  expect(container.textContent).not.toMatch(/[\u200B\u202E]/)
  fireEvent.click(getByText('Ship[U+200B] it'))
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ label: LABEL }), false)
})

// The live check: after an answer, the item's Activity drew the question and the answer as written.
const ASKED = 'Deploy the ⁦‮esac⁩ build?'
const ANSWER = 'Deploy​ today'

function activityOf(events: BotItemEvent[], item = makeTestBotItem(1, { status: 'working' })) {
  return render(
    <TooltipProvider>
      <BotItemActivityList bot={fixtureCos} item={item} events={events} />
    </TooltipProvider>
  )
}

const askEvent: BotItemEvent = {
  id: 'q1',
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: {
    text: ASKED,
    ask: { questions: [{ prompt: ASKED, options: [{ label: ANSWER }, { label: 'Wait' }] }] }
  },
  at: 1
}
const hidden = /[​‮⁦⁩]/

it("marks the Activity's Answered line, its Replying to line and the answer's words", () => {
  const between: BotItemEvent = {
    id: 'c2',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: 'Build is ready.' },
    at: 2
  }
  const answer: BotItemEvent = {
    id: 'r1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: ANSWER, answers: 'q1' },
    at: 3
  }
  activityOf([askEvent, between, answer])
  const folded = document.querySelector<HTMLElement>(
    '[data-bot-item-comment-id="q1"] button[aria-expanded="false"]'
  )!
  expect(folded.textContent).toContain('Answered')
  expect(folded.textContent).toContain('[U+2066][U+202E]esac[U+2069]')
  expect(folded.getAttribute('title')).toContain('Deploy[U+200B] today')
  expect(folded.getAttribute('title')).not.toMatch(hidden)
  const answerCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="r1"]')!
  expect(answerCard.textContent).toContain('Deploy[U+200B] today')
  const replying = answerCard.querySelector<HTMLElement>('button[aria-label^="Replying to:"]')!
  expect(replying.textContent).toContain('[U+202E]esac')
  expect(replying.getAttribute('aria-label')).toContain('[U+202E]esac')
  expect(replying.getAttribute('aria-label')).not.toMatch(hidden)
  expect(document.body.textContent).not.toMatch(hidden)
})

it('marks the open question line while the item waits on it', () => {
  const { container } = activityOf(
    [askEvent],
    makeTestBotItem(1, { status: 'needs_you', question: { eventId: 'q1', text: ASKED } })
  )
  const open = container.querySelector('[data-bot-item-question="waiting"]')!
  expect(open.textContent).toContain('[U+2066][U+202E]esac[U+2069] build?')
  expect(container.textContent).not.toMatch(hidden)
})

/** No title, aria-label or aria-description under `root` carries a raw hidden character. */
function expectNoRawAttributes(root: Element): void {
  for (const node of root.querySelectorAll('[title], [aria-label], [aria-description]')) {
    for (const name of ['title', 'aria-label', 'aria-description']) {
      expect(node.getAttribute(name) ?? '').not.toMatch(hidden)
    }
  }
}

it("names the open question's reply rows by the marked question", () => {
  const { container } = render(
    <BotItemQuickReplyRows
      question={ASKED}
      quickReplies={[{ label: ANSWER, recommended: false }]}
      onPick={() => {}}
      onOther={() => {}}
      onAnswerInBox={() => {}}
    />,
    { wrapper: TooltipProvider }
  )
  const group = container.querySelector('[role="group"]')!
  expect(group.getAttribute('aria-label')).toBe('Deploy the [U+2066][U+202E]esac[U+2069] build?')
  expectNoRawAttributes(container)
})

it('marks the Replying to line above the comment box, its label included', () => {
  const mark: BotItemReplyMark = {
    quote: { id: 'q1:0', eventId: 'q1', line: ASKED, replies: false, asker: 'Helper' },
    hide: () => {},
    show: () => {},
    reveal: () => {},
    boxClass: '',
    selected: false,
    keyDown: () => false,
    placeholder: '',
    crowded: false
  }
  const { container } = render(
    <TooltipProvider>
      <BotItemReplyingTo mark={mark} />
    </TooltipProvider>
  )
  expect(container.textContent).toContain(
    'Replying to: Deploy the [U+2066][U+202E]esac[U+2069] build?'
  )
  expect(container.textContent).not.toMatch(hidden)
  const button = container.querySelector<HTMLElement>('button[aria-label^="Replying to:"]')!
  expect(button.getAttribute('aria-label')).toContain('[U+2066][U+202E]esac[U+2069]')
  expectNoRawAttributes(container)
})
