// @vitest-environment happy-dom
// BAD-1471: the "Handed to" row of a handoff to a bot on a paired computer opens the chat it went to,
// through the real card, where this window is that computer and its own host names the chat.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as OpenSender from '@/lib/agent-session/open/open-agent-message-sender'

const host = vi.hoisted(() => ({
  installationId: 'install-laptop',
  chatId: null as string | null,
  calls: [] as { method: string; params: unknown; target: unknown }[],
  opened: [] as { address: string; target: unknown }[]
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: unknown, method: string, params: unknown) => {
    host.calls.push({ method, params, target })
    if (method === 'status.get') {
      return { hostDescriptor: { installationId: host.installationId } }
    }
    if (method === 'bots.request.outcome') {
      return { outcome: null, answer: null, mailIds: [], chatId: host.chatId }
    }
    throw new Error(`unexpected ${method}`)
  }
}))
vi.mock('@/lib/agent-session/open/open-agent-message-sender', async (importOriginal) => ({
  ...(await importOriginal<typeof OpenSender>()),
  openOrchestrationDispatch: async (address: string, _label: string, target: unknown) => {
    host.opened.push({ address, target })
  }
}))

import { NativeChatClientAskRequestCard } from '@/components/native-chat/NativeChatClientAskRequestCard'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { BotRequestCard } from '../../../../shared/bots/requests/bot-request-card'

const CHAT = '55555555-5555-4555-8555-555555555555'

function card(installationId: string): BotRequestCard {
  return {
    toBotId: 'Pilot',
    toBotName: 'Pilot',
    purpose: 'handoff',
    subject: 'Build the export page',
    messageId: 'msg_0a1b2c3d4e5f',
    client: { installationId, computer: 'Laptop' }
  }
}

function Card({ to }: { to: string }): React.JSX.Element {
  return (
    <TooltipProvider>
      <NativeChatClientAskRequestCard
        card={card(to)}
        client={card(to).client!}
        cardId="item-1"
        timestamp={1_000}
      />
    </TooltipProvider>
  )
}

beforeEach(() => {
  host.chatId = null
  host.calls = []
  host.opened = []
})
afterEach(cleanup)

it("opens the chat the handoff went to once this computer admitted it, and reads it from this computer's own host", async () => {
  const { container } = render(<Card to="install-laptop" />)
  await waitFor(() =>
    expect(host.calls.some((call) => call.method === 'bots.request.outcome')).toBe(true)
  )
  // Not admitted yet: the name is a name.
  expect(container.querySelector('[data-fork-handoff-chat]')).toBeNull()
  expect(container.textContent).toContain('Pilot')
  // Admitted on its approval: the bots change, and the next read names the chat.
  host.chatId = CHAT
  emitBotsChangedWindowEvent('local')
  const link = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-fork-handoff-chat]')
    expect(found).not.toBeNull()
    return found!
  })
  expect(link.textContent).toBe('Pilot')
  fireEvent.click(link)
  expect(host.opened).toEqual([{ address: `orca_session_id:${CHAT}`, target: { kind: 'local' } }])
  // Read from this window's own host by the card's own message id, not as an ask on a client.
  expect(
    host.calls.filter((call) => call.method === 'bots.request.outcome').map((call) => call.params)
  ).toContainEqual({ messageId: 'msg_0a1b2c3d4e5f' })
})

it('leaves the name plain when the handoff went to another computer', async () => {
  host.chatId = CHAT
  const { container } = render(<Card to="install-elsewhere" />)
  // This computer's installation id is read once per window (the first test read it); let it land.
  await act(async () => {
    await Promise.resolve()
  })
  expect(container.textContent).toContain('Pilot')
  expect(container.querySelector('[data-fork-handoff-chat]')).toBeNull()
  expect(host.calls.some((call) => call.method === 'bots.request.outcome')).toBe(false)
})
