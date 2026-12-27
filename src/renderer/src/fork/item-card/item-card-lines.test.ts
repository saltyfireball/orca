// BAD-2034: the owner's Done or Waiting from the desktop Items panel shows what the host did on the
// items' Linear cards, through the panel's own status call.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const shown = vi.hoisted(() => ({
  info: [] as string[],
  warning: [] as string[],
  answer: {} as unknown
}))
vi.mock('sonner', () => ({
  toast: {
    info: (text: string) => shown.info.push(text),
    warning: (text: string) => shown.warning.push(text)
  }
}))
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { id: string }) => bot.id,
  callBotRpc: async () => shown.answer
}))
vi.mock('../../components/bots/hosts/bot-host-capability', () => ({ botHostTakes: () => true }))

import { setBotItemsStatus } from '../../components/bots/items/list/bot-item-bulk-writes'

const BOT = { id: 'b1', hostId: 'local' } as never

beforeEach(() => {
  shown.info = []
  shown.warning = []
})

describe('the Items panel status call', () => {
  it('tells the owner a card moved, and warns when one was not', async () => {
    shown.answer = {
      items: [],
      forkCards: ['Card ABC-50 moved to Done, with the proof as a comment.']
    }
    await expect(setBotItemsStatus(BOT, ['u1'], 'done')).resolves.toBe(shown.answer)
    expect(shown.info).toEqual(['Card ABC-50 moved to Done, with the proof as a comment.'])

    shown.answer = {
      items: [],
      forkCards: [
        'The item is closed, but card ABC-52 was NOT moved: Linear refused. Move it in Linear.'
      ]
    }
    await setBotItemsStatus(BOT, ['u2'], 'done')
    expect(shown.warning).toEqual([
      'The item is closed, but card ABC-52 was NOT moved: Linear refused. Move it in Linear.'
    ])
  })

  it('shows nothing for an item with no card or an older host', async () => {
    shown.answer = { items: [] }
    await setBotItemsStatus(BOT, ['u1'], 'done')
    expect([...shown.info, ...shown.warning]).toEqual([])
  })
})
