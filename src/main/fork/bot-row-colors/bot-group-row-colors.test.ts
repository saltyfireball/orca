// Group row colors (BAD-1159): set through the real RPC dispatcher and the real room store on a
// SQLite file, written through the fork tables worker (BAD-1645), then listed after a restart that
// loads the same file. The color lives beside the record, so a record rewrite keeps it.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcRequest } from '../../runtime/rpc/core'
import { BOT_GROUP_METHODS } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { forkBotRoomMethods } from '../../runtime/rpc/methods/fork/fork-bot-rooms'
import { OwnerTokenStore } from '../owner-token/owner-token-store'
import { resetForkInboxSourcesForTests } from '../idle-recovery/idle-recovery-sources'
import { room } from '../bot-room-hops/bot-room-hops-test-room'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { forkTableWritesSettled } from '../fork-tables/fork-tables-client'

let dir = ''
let tables: ForkTablesTestHost | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bot-group-colors-'))
})

afterEach(() => {
  tables?.close()
  tables = undefined
  resetForkInboxSourcesForTests()
  rmSync(dir, { recursive: true, force: true })
})

const call = (method: string, params: Record<string, unknown> = {}): RpcRequest => ({
  id: 'req-1',
  authToken: 'tok',
  method,
  params
})

function host(file: string, tokens: OwnerTokenStore) {
  const r = room({}, new SyncDatabase(file))
  const dispatcher = new RpcDispatcher({
    runtime: r.runtime,
    methods: [...BOT_GROUP_METHODS, ...forkBotRoomMethods(() => tokens)]
  })
  const listed = () =>
    dispatcher.dispatch(call('bots.groups.list'), { caller: { kind: 'desktop' } })
  return { ...r, dispatcher, listed }
}

it("keeps a group's color beside its record: set by the owner or the owner token, listed by another runtime, dropped with the group", async () => {
  const file = join(dir, 'rooms.db')
  const tokens = new OwnerTokenStore(dir)
  const token = (await tokens.mint()).token
  const first = host(file, tokens)
  tables = await installForkTablesForTest(file)
  const color = (params: Record<string, unknown>, caller?: { kind: 'desktop' | 'local-cli' }) =>
    first.dispatcher.dispatch(
      call('fork.botRooms.color', { groupId: first.group.id, ...params }),
      caller ? { caller } : {}
    )

  // A shell without the owner token, and a wrong token, change nothing.
  expect(await color({ color: '#14b8a6' }, { kind: 'local-cli' })).toMatchObject({ ok: false })
  expect(await color({ color: '#14b8a6', ownerToken: `${token}x` })).toMatchObject({ ok: false })
  expect(await color({ color: 'teal' }, { kind: 'desktop' })).toMatchObject({ ok: false })
  expect(await first.listed()).toMatchObject({ ok: true, result: { groups: [{ id: 'room-1' }] } })
  expect(await first.listed()).not.toHaveProperty('result.groups.0.forkRowColor')

  expect(await color({ color: '#14b8a6' }, { kind: 'desktop' })).toMatchObject({
    ok: true,
    result: { color: '#14b8a6' }
  })
  expect(await color({ color: '#a855f7', ownerToken: token })).toMatchObject({ ok: true })
  // A membership edit writes the record back without the color, and a stored copy that carries
  // one is not what is listed.
  first.groups.store.put({ ...first.group, revision: 2, forkRowColor: '#000000' })

  await tables.restart()
  const second = host(file, tokens)
  expect(await second.listed()).toMatchObject({
    ok: true,
    result: { groups: [{ id: first.group.id, forkRowColor: '#a855f7' }] }
  })

  expect(await color({ color: null }, { kind: 'desktop' })).toMatchObject({ ok: true })
  expect(await second.listed()).not.toHaveProperty('result.groups.0.forkRowColor')

  await color({ color: '#ef4444' }, { kind: 'desktop' })
  await forkTableWritesSettled()
  first.groups.store.deleteGroup(first.group.id)
  const left = new SyncDatabase(file)
    .prepare('SELECT count(*) AS n FROM fork_bot_group_row_colors')
    .get()
  expect(Number(left?.n)).toBe(0)
})
