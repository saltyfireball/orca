import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { HandlerContext } from '../dispatch/dispatch'
import { forkRoomRunsInChat } from './bot-room-lookup'

const GROUP: BotGroup = {
  id: 'room-1',
  name: 'Harbor',
  hostId: 'local',
  revision: 1,
  folder: '/work/harbor',
  folderWorkspaceId: 'folder:harbor',
  createdAt: 0,
  members: [{ botId: 'bot-a', sessionId: 'bot-group-member-a' }],
  threads: [
    {
      id: 'thread-1',
      createdAt: 0,
      members: [
        { botId: 'bot-a', sessionId: 'bot-group-member-a2' },
        { botId: 'bot-b', sessionId: 'bot-group-member-b2' }
      ]
    }
  ],
  replyMode: { kind: 'all' }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup calls only bots.groups.list.
const client = {
  call: async () => ({ id: 'r', ok: true, result: { groups: [GROUP] }, _meta: { runtimeId: 'x' } })
} as unknown as HandlerContext['client']

describe('--runs-in room:<roomId>[:<threadId>]', () => {
  it("names the bot's own member session in that room or thread, and refuses a bot that is not a member", async () => {
    const ada = { id: 'bot-a', name: 'Ada' }
    const bo = { id: 'bot-b', name: 'Bo' }
    expect(await forkRoomRunsInChat(client, 'room:room-1', ada)).toEqual({
      chat: { sessionId: 'bot-group-member-a' }
    })
    expect(await forkRoomRunsInChat(client, 'room:harbor:thread-1', bo)).toEqual({
      chat: { sessionId: 'bot-group-member-b2' }
    })
    expect(await forkRoomRunsInChat(client, 'room:thread-1', ada)).toEqual({
      chat: { sessionId: 'bot-group-member-a2' }
    })
    await expect(forkRoomRunsInChat(client, 'room:room-1', bo)).rejects.toThrow(
      'Bo is not a member of Harbor'
    )
    await expect(forkRoomRunsInChat(client, 'room:elsewhere', ada)).rejects.toThrow(
      'No group room elsewhere'
    )
    expect(await forkRoomRunsInChat(client, 'chat', ada)).toEqual({})
  })
})
