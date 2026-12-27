// @vitest-environment happy-dom
// Fork BAD-1900: an item card's text selects and copies. Its buttons' labels (a step title, an
// option) take a selection, and a mouse click that ends selecting text over its target reaches no
// handler, so a drag over an option picks nothing and a drag over a step title opens nothing; a
// plain click, a keyboard press and a click beside a selection still work.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { botItemStepsFromEvents } from '../../../../shared/bots/bot-item-steps'
import { BotItemActivityCard } from '../../components/bots/items/activity/BotItemActivityCard'
import { BotItemQuickReplyRows } from '../../components/bots/items/questions/BotItemQuickReplyRows'
import { BotItemSteps } from '../../components/bots/items/BotItemSteps'
import { FORK_SELECTABLE_CARD_CLASS } from './selectable-card-text'

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  cleanup()
})

/** What a drag over the node's words leaves: a selection of them. */
function dragSelect(node: Node): void {
  const range = document.createRange()
  range.selectNodeContents(node)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

/** The click a mouse sends on release (detail 1); a keyboard press sends detail 0. */
const mouseClick = (node: Element): boolean => fireEvent.click(node, { detail: 1 })

function AskCard({ onPick }: { onPick: () => void }): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotItemActivityCard at={0} name="Helper">
        <p>Rotate the sample token before the next run.</p>
        <BotItemQuickReplyRows
          question="Is the sample token rotated?"
          quickReplies={[
            { label: 'Rotated it, go on', recommended: true },
            { label: 'Not yet', recommended: false }
          ]}
          onPick={onPick}
          onOther={() => {}}
          onAnswerInBox={() => {}}
        />
      </BotItemActivityCard>
    </TooltipProvider>
  )
}

const option = (label: string): HTMLElement =>
  screen.getByText(label).closest('button') as HTMLElement

it('makes an item card and its buttons take a text selection', () => {
  render(<AskCard onPick={() => {}} />)
  const card = document.querySelector<HTMLElement>('[data-item-activity-card]')!
  for (const name of FORK_SELECTABLE_CARD_CLASS.split(' ')) {
    expect(card.classList.contains(name)).toBe(true)
  }
  expect(FORK_SELECTABLE_CARD_CLASS).toContain('[&_button]:select-text')
})

it('picks no option when a drag selected its label, and picks it on a plain click', () => {
  const onPick = vi.fn()
  render(<AskCard onPick={onPick} />)
  dragSelect(screen.getByText('Rotated it, go on'))
  mouseClick(option('Rotated it, go on'))
  expect(onPick).not.toHaveBeenCalled()
  expect(document.getSelection()!.toString()).toBe('Rotated it, go on')

  document.getSelection()!.removeAllRanges()
  mouseClick(option('Rotated it, go on'))
  expect(onPick).toHaveBeenCalledTimes(1)
})

it('picks an option beside a selection of the comment, and on a key press over a selection', () => {
  const onPick = vi.fn()
  render(<AskCard onPick={onPick} />)
  dragSelect(screen.getByText('Rotate the sample token before the next run.'))
  mouseClick(option('Not yet'))
  expect(onPick).toHaveBeenCalledTimes(1)

  dragSelect(screen.getByText('Not yet'))
  fireEvent.click(option('Not yet'), { detail: 0 })
  expect(onPick).toHaveBeenCalledTimes(2)
})

const steps = botItemStepsFromEvents(
  {
    id: 1,
    data: {
      steps: [
        { title: 'Open the sample dashboard', text: 'Settings > Tokens > New' },
        { title: 'Paste the new token into the form' }
      ]
    }
  },
  [],
  'e1'
)!

it('opens and ticks no step when a drag selected its title; a plain click still does', () => {
  const onMark = vi.fn(() => Promise.resolve(true))
  render(<BotItemSteps view={steps} onMark={onMark} />, { wrapper: TooltipProvider })
  const section = document.querySelector<HTMLElement>('[data-bot-item-steps]')!
  expect(section.classList.contains('[&_button]:select-text')).toBe(true)
  // Step 2 is not the current one: its title is a button that opens it.
  const title = screen.getByText('Paste the new token into the form')
  const opener = title.closest('button')!
  expect(opener.getAttribute('aria-expanded')).toBe('false')

  dragSelect(title)
  mouseClick(opener)
  expect(opener.getAttribute('aria-expanded')).toBe('false')
  expect(document.getSelection()!.toString()).toBe('Paste the new token into the form')

  // The step's checkbox sits beside the selection: ticking it still works.
  const box = screen.getByRole('checkbox', { name: 'Done: step 2' })
  mouseClick(box)
  expect(onMark).toHaveBeenCalledTimes(1)

  document.getSelection()!.removeAllRanges()
  mouseClick(opener)
  expect(opener.getAttribute('aria-expanded')).toBe('true')
})

it('copies a step text block as selected words', () => {
  render(<BotItemSteps view={steps} onMark={() => Promise.resolve(true)} />, {
    wrapper: TooltipProvider
  })
  const block = screen.getByText('Settings > Tokens > New')
  dragSelect(block)
  mouseClick(block)
  expect(document.getSelection()!.toString()).toBe('Settings > Tokens > New')
})
