// @vitest-environment happy-dom
// BAD-1965: an item update in a bot's chat carries an item's ask or comment words; its preview line
// and its folded subjects draw hidden and direction characters as [U+XXXX] marks. Display only.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../../shared/bots/items/bot-item-mail-sender'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

afterEach(cleanup)

const raw = /[​‮⁦⁩]/
const ASK = 'Answered: Merge the ⁦‮hsif⁩ branch​ now?'
const MARKED = 'Answered: Merge the [U+2066][U+202E]hsif[U+2069] branch[U+200B] now?'

function itemMail(subjects: readonly string[]): NativeChatMessage & { from: AgentMessageSource } {
  let text = ''
  const messages = subjects.map((subject, index) => {
    const header = `──── From: ${BOT_ITEM_MAIL_SENDER} ────\nSubject: `
    const start = text.length + header.length
    text += `${header}${subject}\n`
    return {
      messageId: `item-update-${index}`,
      runId: 'run_items',
      from: BOT_ITEM_MAIL_SENDER,
      content: { subject: [start, start + subject.length] as const }
    }
  })
  return {
    id: 'item-mail',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders: [
        {
          name: 'Items',
          party: { address: BOT_ITEM_MAIL_SENDER, terminalHandle: null, orcaSessionId: null }
        }
      ],
      orchestration: { message: 'mail-notice', mailbox: 'bot', dispatchId: null, messages }
    }
  }
}

function renderCard(message: NativeChatMessage & { from: AgentMessageSource }) {
  return render(
    <TooltipProvider>
      <NativeChatAgentMessageCard message={message} from={message.from} onRefolded={() => {}} />
    </TooltipProvider>
  )
}

function expectNoRaw(root: Element): void {
  expect(root.textContent).not.toMatch(raw)
  for (const node of root.querySelectorAll('[title], [aria-label]')) {
    expect(node.getAttribute('title') ?? '').not.toMatch(raw)
    expect(node.getAttribute('aria-label') ?? '').not.toMatch(raw)
  }
}

it("marks one item update's preview line", () => {
  const { container } = renderCard(itemMail([ASK]))
  expect(container.textContent).toContain(MARKED)
  expectNoRaw(container)
})

it("marks a folded batch's first subject and, opened, each message's subject", () => {
  const { container } = renderCard(itemMail([ASK, 'Item closed']))
  expect(container.textContent).toContain(MARKED)
  expectNoRaw(container)
  fireEvent.click(container.querySelector<HTMLElement>('button[aria-expanded="false"]')!)
  const row = container.querySelector<HTMLElement>('[data-testid="folded-mail-item"]')!
  expect(row.textContent).toContain(MARKED)
  expect(row.querySelector('[title]')?.getAttribute('title')).toBe(MARKED)
  expectNoRaw(container)
})
