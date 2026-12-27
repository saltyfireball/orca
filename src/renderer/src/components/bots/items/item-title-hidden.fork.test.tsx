// @vitest-environment happy-dom
// BAD-1986: a bot writes its own item titles, so each place one is drawn (the item's header, its list
// row, the pane's spoken "Item N of M", the chat's status row and item chip) shows its hidden and
// direction characters as [U+XXXX] marks, in the text and in title and aria-label. Display only.
import { act, cleanup, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemNoteView } from '../../../../../shared/bots/items/bot-item-note'
import { NativeChatBotItemStatusRow } from '../../native-chat/bot-items/NativeChatBotItemStatusRow'
import { ItemChip } from '../../native-chat/bot-items/NativeChatBotItemChip'
import { BotItemHeader } from './BotItemHeader'
import { BotItemPaneFrame, type BotItemPaneSlots } from './BotItemPane'
import { BotItemRow } from './list/BotItemRow'
import { BotItemHoverCard } from './list/BotItemHoverCard'
import type { BotItemWalkState } from './use-bot-item-walk'

vi.mock('@/components/bots/items/opening/bot-item-open', () => ({ openBotItemInHome: vi.fn() }))

afterEach(cleanup)

const TITLE = 'Ship the \u202Egnorw\u202C fix\u200B now'
const MARKED = 'Ship the [U+202E]gnorw[U+202C] fix[U+200B] now'
const RAW = /[\u200B\u202C\u202E]/
const BOT = makeTestBot({ id: 'bot-a', name: 'Atlas' })
const ITEM = makeTestBotItem(3, { title: TITLE, status: 'working' })
const SNOOZING = { snooze: () => {}, pick: () => {}, dialog: null }
const NOOP = (): void => {}

/** Every title and aria-label in `root`, and its text. */
function drawn(root: Element): string[] {
  return [
    root.textContent ?? '',
    ...[...root.querySelectorAll('[title], [aria-label]')].flatMap((node) =>
      ['title', 'aria-label'].map((name) => node.getAttribute(name) ?? '')
    )
  ]
}

function expectMarked(root: Element): void {
  for (const text of drawn(root)) {
    expect(text).not.toMatch(RAW)
  }
}

it("marks the header's title and its tooltip", () => {
  const { container } = render(
    <TooltipProvider>
      <BotItemHeader
        bot={BOT}
        item={ITEM}
        chatTitle="Home"
        deleted={false}
        onStatus={NOOP}
        snoozing={SNOOZING}
        headerRef={createRef()}
      />
    </TooltipProvider>
  )
  const heading = container.querySelector('h2')!
  expect(heading.getAttribute('title')).toBe(MARKED)
  expect(heading.textContent).toBe(`#3 ${MARKED}`)
  expectMarked(container)
})

it("marks the list row's title and checkbox label", () => {
  const { container } = render(
    <TooltipProvider>
      <BotItemRow
        bot={BOT}
        item={ITEM}
        stale={false}
        snoozing={SNOOZING}
        unseen={false}
        selected={false}
        selecting={false}
        now={10_000}
        onSelect={NOOP}
        onAction={NOOP}
      />
    </TooltipProvider>
  )
  expect(container.textContent).toContain(MARKED)
  expectMarked(container)
})

// Since v1.4.317 the row's tooltip is its hover card, which always shows the whole title.
it("marks the title in the list row's hover card", () => {
  const { container } = render(
    <BotItemHoverCard
      bot={BOT}
      item={ITEM}
      question={null}
      waitingCard={null}
      wait={null}
      onOpen={NOOP}
      onClose={NOOP}
    />
  )
  expect(container.textContent).toContain(MARKED)
  expectMarked(container)
})

it('speaks the marked title when a step shows the next item', () => {
  let slots: BotItemPaneSlots | null = null
  const walk = (uid: string, index: number): BotItemWalkState => ({
    uid,
    place: { index, total: 2 },
    pending: false,
    failed: false,
    canStep: () => true,
    open: NOOP,
    step: NOOP,
    retry: NOOP,
    markGone: NOOP,
    close: () => null
  })
  const pane = (state: BotItemWalkState) => (
    <TooltipProvider>
      <BotItemPaneFrame walk={state} offline={false} onBack={NOOP}>
        {(given) => {
          slots = given
          return null
        }}
      </BotItemPaneFrame>
    </TooltipProvider>
  )
  const first: BotItem = makeTestBotItem(1, { title: 'First' })
  const { container, rerender } = render(pane(walk(first.uid, 1)))
  act(() => slots!.onShown(first))
  rerender(pane(walk(ITEM.uid, 2)))
  act(() => slots!.onShown(ITEM))
  expect(container.querySelector('[role="status"]')?.textContent).toBe(`Item 2 of 2: ${MARKED}`)
})

it("marks the chat's status row and item chip, text, tooltip and label", () => {
  const entry = {
    uid: ITEM.uid,
    number: 3,
    title: TITLE,
    status: 'done' as const,
    event: 'status' as const,
    from: 'working' as const,
    to: 'done' as const
  }
  const note: BotItemNoteView = { noteId: 'n-1', by: 'bot', entries: [entry] }
  const { container } = render(
    <TooltipProvider>
      <NativeChatBotItemStatusRow note={note} />
      <ItemChip item={entry} />
    </TooltipProvider>
  )
  const row = container.querySelector('[data-bot-item-status-row]')!
  expect(row.getAttribute('aria-label')).toBe(`${MARKED}, Done`)
  expect(row.querySelector('[title]')?.getAttribute('title')).toBe(MARKED)
  expect(row.textContent).toContain(MARKED)
  expect(container.querySelectorAll(`[aria-label="${MARKED}, Done"]`)).toHaveLength(2)
  expectMarked(container)
})
