// @vitest-environment happy-dom
// BAD-1965: a bot ask's line in the Decision inbox draws hidden and direction characters as
// [U+XXXX] marks, as the item's own question lines do. Display only.
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/bot-catalog', () => ({ useBots: vi.fn(), openBotHomeTab: vi.fn() }))
vi.mock('@/components/bots/items/bot-item-open', () => ({ openBotItem: vi.fn() }))
vi.mock('@/components/bots/use-bot-host-label', () => ({ useBotHostLabel: () => null }))
vi.mock('../decision-inbox/decision-inbox-store', () => ({ closeForkDecisionInbox: vi.fn() }))
vi.mock('./bot-asks-store', () => ({
  useForkBotAsks: vi.fn(),
  useForkBotAsksEnabled: () => false
}))

const { ForkDecisionInboxBotAsks } = await import('./ForkDecisionInboxBotAsks')
const { bot, botAsk } = await import('../needs-you/needs-you-test-kit')

afterEach(cleanup)

it("marks the ask's question line", () => {
  const ask = botAsk(bot('m'), 4, 1_000, {
    title: 'Weekly notes',
    question: { eventId: 'e4', text: 'Post the ⁦‮drow⁩ notes​ now?' }
  })
  const { container } = render(<ForkDecisionInboxBotAsks asks={[ask]} now={2_000} />)
  expect(container.textContent).toContain(
    'Post the [U+2066][U+202E]drow[U+2069] notes[U+200B] now?'
  )
  expect(container.textContent).not.toMatch(/[​‮⁦⁩]/)
})
