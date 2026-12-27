import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/groups/bot-group'
import type { HandlerContext } from '../dispatch/dispatch'
import { forkRoomRunsInChat } from './bot-room-lookup'
import { FORK_BOT_ROOM_HANDLERS } from './bot-room-handlers'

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

// BAD-1242: room selectors by id prefix, through the `orca bot room` handlers that share the lookup.
function room(id: string, name: string, threadIds: string[] = []): BotGroup {
  return {
    ...GROUP,
    id,
    name,
    members: [{ botId: 'bot-a', sessionId: `member-${id}` }],
    threads: threadIds.map((threadId) => ({
      id: threadId,
      createdAt: 0,
      members: [{ botId: 'bot-a', sessionId: `member-${threadId}` }]
    }))
  }
}

const ROOMS: BotGroup[] = [
  room('5e1f0a92-7c3d-4b8e-9f21-0d6a4c3b2e10', 'Lighthouse', [
    '9a7b6c5d-1e2f-4a3b-8c4d-5e6f7a8b9c0d'
  ]),
  room('7d4e2b10-aa01-4c55-8e3a-1f2b3c4d5e6f', 'Quarry'),
  room('7d4e2b10-bb02-4f66-9a4b-2a3b4c5d6e7f', 'Orchard')
]

async function roomCommand(
  key: string,
  flags: Record<string, string>
): Promise<{ printed: string[]; calls: { method: string; params: unknown }[] }> {
  const printed: string[] = []
  const calls: { method: string; params: unknown }[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(line)
  })
  const ctx = {
    flags: new Map(Object.entries(flags)),
    json: true,
    cwd: '/tmp',
    client: {
      call: async (method: string, params: unknown) => {
        calls.push({ method, params })
        const result =
          method === 'bots.groups.list'
            ? { groups: ROOMS }
            : method === 'bots.list'
              ? { bots: [{ id: 'bot-a', name: 'Ada' }], threadReplies: false }
              : { room: { name: 'x', members: [], replyMode: { kind: 'all' } }, messages: [] }
        return { id: 'r', ok: true, result, _meta: { runtimeId: 'x' } }
      }
    }
  } as unknown as HandlerContext
  await FORK_BOT_ROOM_HANDLERS[key]!(ctx)
  return { printed, calls }
}

describe('orca bot room <room> by id prefix (BAD-1242)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('picks the one group or thread whose id starts with 8 or more characters', async () => {
    const { printed } = await roomCommand('bot room members', { room: '5e1f0a92' })
    expect(JSON.parse(printed[0]!).result.room).toMatchObject({
      groupId: '5e1f0a92-7c3d-4b8e-9f21-0d6a4c3b2e10',
      name: 'Lighthouse',
      threadId: null
    })
    const thread = await roomCommand('bot room members', { room: '9A7B6C5D-1e2f' })
    expect(JSON.parse(thread.printed[0]!).result.room).toMatchObject({
      name: 'Lighthouse',
      threadId: '9a7b6c5d-1e2f-4a3b-8c4d-5e6f7a8b9c0d'
    })
    vi.stubEnv('ORCA_OWNER_TOKEN', 'owner-token')
    const read = await roomCommand('bot room read', { room: '7d4e2b10-aa' })
    expect(read.calls.at(-1)).toMatchObject({
      method: 'fork.botRooms.read',
      params: { groupId: '7d4e2b10-aa01-4c55-8e3a-1f2b3c4d5e6f' }
    })
  })

  it('refuses a prefix more than one room id starts with, listing the full ids', async () => {
    for (const key of ['bot room read', 'bot room post', 'bot room stop']) {
      await expect(roomCommand(key, { room: '7d4e2b10', text: 'hi' })).rejects.toThrow(
        'More than one group room id starts with 7d4e2b10: use the full id (7d4e2b10-aa01-4c55-8e3a-1f2b3c4d5e6f (Quarry), 7d4e2b10-bb02-4f66-9a4b-2a3b4c5d6e7f (Orchard)).'
      )
    }
  })

  it('does not match a prefix under 8 characters, and the not-found text lists each room as name (id)', async () => {
    await expect(roomCommand('bot room members', { room: '5e1f0a9' })).rejects.toThrow(
      'No group room 5e1f0a9. Rooms: Lighthouse (5e1f0a92-7c3d-4b8e-9f21-0d6a4c3b2e10), Quarry (7d4e2b10-aa01-4c55-8e3a-1f2b3c4d5e6f), Orchard (7d4e2b10-bb02-4f66-9a4b-2a3b4c5d6e7f)'
    )
  })
})
