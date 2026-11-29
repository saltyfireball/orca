// BAD-1077: `orca bot chats-cleanup --bot` with a name no bot has fails instead of an empty list.
import { describe, expect, it, vi } from 'vitest'
import { FORK_BOT_CHAT_CLEANUP_HANDLERS } from './bot-chat-cleanup-handlers'

describe('bot chats-cleanup with a bot name no bot has', () => {
  it('fails naming the bots, through the real bots.list lookup', async () => {
    const call = vi.fn(async () => ({ result: { bots: [{ id: 'id-1', name: 'Aria' }] } }))
    await expect(
      FORK_BOT_CHAT_CLEANUP_HANDLERS['bot chats-cleanup']({
        flags: new Map<string, string | boolean>([['bot', 'Old Name']]),
        json: false,
        client: { call }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
      } as never)
    ).rejects.toThrow('No bot named "Old Name". Bots: Aria')
    expect(call).toHaveBeenCalledTimes(1)
  })
})
