// Pause all over bot room hand-offs (BAD-818): the real room store (SQLite), BotGroupRuntime and
// hand-off, with the real switch in a temporary data folder. A reply naming another member wakes
// nobody while paused (also with an unreadable switch), is kept across a restart, and goes on once
// at resume-all; a person's post still starts its turns.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => true
}))

import SyncDatabase from '../../sqlite/sync-database'
import { startBotGroupsSoon } from '../../bots/groups/bot-group-runtime'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { resetForkTablesForTests } from '../fork-tables/fork-tables-client'
import { resetForkInboxSourcesForTests } from '../idle-recovery/idle-recovery-sources'
import { room } from '../bot-room-hops/bot-room-hops-test-room'
import { countPauseAllRoomHolds } from './pause-all-room-hold-store'
import { releaseForkPauseAllRoomHolds } from './pause-all-room-release'
import {
  PAUSE_ALL_LATCH_FILE_NAME,
  PAUSE_ALL_STATE_FILE_NAME,
  refreshForkPauseAll,
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from './pause-all-state'

let tables: ForkTablesTestHost | null = null

/** A room database on a file, with the fork tables worker on it: a restart reads the holds back. */
async function onFile(): Promise<SyncDatabase> {
  const file = join(paths.userData, 'orchestration.db')
  const db = new SyncDatabase(file)
  tables = await installForkTablesForTest(file)
  return db
}

/** The app stops (cleanly, or `crashed` with writes still queued) with the switch released by hand
 *  while it is down, as both files go (BAD-1445); the next start reads the holds from the file. */
async function releasedWhileDown(crashed = false): Promise<void> {
  await (crashed ? tables!.crash() : tables!.restart())
  rmSync(join(paths.userData, PAUSE_ALL_STATE_FILE_NAME), { force: true })
  rmSync(join(paths.userData, PAUSE_ALL_LATCH_FILE_NAME), { force: true })
  resetForkPauseAllCacheForTests()
  await refreshForkPauseAll()
}

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-room-'))
  resetForkPauseAllCacheForTests()
  resetForkTablesForTests()
})
afterEach(() => {
  tables?.close()
  tables = null
  resetForkInboxSourcesForTests()
  rmSync(paths.userData, { recursive: true, force: true })
})

describe('pause all over bot room hand-offs', () => {
  it('holds a hand-off while paused and lets it go on once at resume-all', async () => {
    const r = room({})
    r.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    expect(await r.reply('post-1', 'bot-a', '@Bo take the next step.')).toEqual([])
    expect(r.turnOn('post-1').handedOff).toEqual([])
    expect(countPauseAllRoomHolds()).toBe(1)
    // A replayed end of the same turn wakes no one either.
    expect(await r.reply('post-1', 'bot-a', '@Bo take the next step.')).toEqual([])

    await writeForkPauseAll(false, { by: 'cli' })
    await vi.waitFor(() => expect(r.wokenBy(r.turnOn('post-1').operationId)).toHaveLength(1))
    await r.settled()
    expect(r.wokenBy(r.turnOn('post-1').operationId)[0]!.turns[0]!.botId).toBe('bot-b')
    expect(countPauseAllRoomHolds()).toBe(0)
    // A second release wakes nobody twice.
    expect(await releaseForkPauseAllRoomHolds(r.groups)).toBe(0)
    expect(r.wokenBy(r.turnOn('post-1').operationId)).toHaveLength(1)
  })

  it('holds with an unreadable switch, and a restart keeps the hold for a release at start', async () => {
    const first = room({}, await onFile())
    first.post('post-1', ['bot-a'])
    writeFileSync(join(paths.userData, PAUSE_ALL_STATE_FILE_NAME), 'not json')
    await refreshForkPauseAll()
    expect(await first.reply('post-1', 'bot-a', '@Cy have a look.')).toEqual([])
    expect(countPauseAllRoomHolds()).toBe(1)

    // The app stops; the switch is released while it is down; a new runtime opens the same database.
    await releasedWhileDown()
    expect(countPauseAllRoomHolds()).toBe(1)
    const again = room({}, first.db)
    expect(await releaseForkPauseAllRoomHolds(again.groups)).toBe(1)
    await again.settled()
    expect(again.wokenBy(again.turnOn('post-1').operationId).map((l) => l.turns[0]!.botId)).toEqual(
      ['bot-c']
    )
  })

  it('releases a kept hold through the real start', async () => {
    const first = room({}, await onFile())
    first.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    expect(await first.reply('post-1', 'bot-a', '@Bo have a look.')).toEqual([])
    await releasedWhileDown()
    const again = room({}, first.db)
    startBotGroupsSoon(again.runtime, () => true)
    await vi.waitFor(() =>
      expect(again.wokenBy(again.turnOn('post-1').operationId)).toHaveLength(1)
    )
    expect(countPauseAllRoomHolds()).toBe(0)
  })

  it('wakes as usual when not paused, and a person post still starts its turn while paused', async () => {
    const r = room({})
    r.post('post-1', ['bot-a'])
    expect(await r.reply('post-1', 'bot-a', '@Bo over to you.')).toHaveLength(1)
    expect(countPauseAllRoomHolds()).toBe(0)

    await writeForkPauseAll(true, { by: 'cli' })
    const post = r.post('post-2', ['bot-b'])
    // The post's own turn is stored to deliver: nothing holds a person's post.
    expect(r.groups.store.message(post.id)!.turns.map((turn) => turn.botId)).toEqual(['bot-b'])
    expect(countPauseAllRoomHolds()).toBe(0)
  })
})

describe('pause all room holds written off the main thread (BAD-1645)', () => {
  it('a release whose claim had not landed when the app died wakes once at the next start', async () => {
    const first = room({}, await onFile())
    first.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    expect(await first.reply('post-1', 'bot-a', '@Bo have a look.')).toEqual([])
    tables!.hangOn.add('pauseAllRoomHolds.settle')
    await writeForkPauseAll(false, { by: 'cli' })
    // The claim is decided but not on disk: nobody is woken before it is.
    await vi.waitFor(() => expect(tables!.hung).toContain('pauseAllRoomHolds.settle'))
    expect(first.wokenBy(first.turnOn('post-1').operationId)).toEqual([])
    await releasedWhileDown(true)
    expect(countPauseAllRoomHolds()).toBe(1)
    const again = room({}, first.db)
    expect(await releaseForkPauseAllRoomHolds(again.groups)).toBe(1)
    await again.settled()
    expect(again.wokenBy(again.turnOn('post-1').operationId)).toHaveLength(1)
    expect(await releaseForkPauseAllRoomHolds(again.groups)).toBe(0)
  })

  it('a hold that had not landed leaves the turn unmarked, so its replay holds it again', async () => {
    const first = room({}, await onFile())
    first.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    tables!.hangOn.add('pauseAllRoomHolds.hold')
    const ending = first.reply('post-1', 'bot-a', '@Bo have a look.').then(
      () => 'answered',
      () => 'failed'
    )
    await vi.waitFor(() => expect(tables!.hung).toContain('pauseAllRoomHolds.hold'))
    expect(first.turnOn('post-1').handedOff).toBeUndefined()
    await tables!.crash()
    // The dying process's hand-off never answers as done.
    expect(await ending).toBe('failed')
    expect(countPauseAllRoomHolds()).toBe(0)
    const again = room({}, first.db)
    expect(await again.reply('post-1', 'bot-a', '@Bo have a look.')).toEqual([])
    expect(again.turnOn('post-1').handedOff).toEqual([])
    expect(countPauseAllRoomHolds()).toBe(1)
  })

  it('fails the hand-off when its hold cannot be written, and keeps none', async () => {
    const r = room({}, await onFile())
    r.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    tables!.crashOn.add('pauseAllRoomHolds.hold')
    await expect(r.reply('post-1', 'bot-a', '@Bo have a look.')).rejects.toThrow(
      /could not be saved/
    )
    expect(r.turnOn('post-1').handedOff).toBeUndefined()
    expect(countPauseAllRoomHolds()).toBe(0)
    expect(r.wokenBy(r.turnOn('post-1').operationId)).toEqual([])
  })

  it('a release whose claim lands after the switch was engaged again gives the hold back', async () => {
    const r = room({}, await onFile())
    r.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    expect(await r.reply('post-1', 'bot-a', '@Bo have a look.')).toEqual([])
    let land = () => {}
    tables!.waitOn.set('pauseAllRoomHolds.settle', new Promise<void>((done) => (land = done)))
    await writeForkPauseAll(false, { by: 'cli' })
    const releasing = releaseForkPauseAllRoomHolds(r.groups)
    await writeForkPauseAll(true, { by: 'cli' })
    tables!.waitOn.clear()
    land()
    expect(await releasing).toBe(0)
    expect(r.wokenBy(r.turnOn('post-1').operationId)).toEqual([])
    expect(r.turnOn('post-1').handedOff).toEqual([])
    expect(countPauseAllRoomHolds()).toBe(1)
  })

  it('fails the hand-off while the holds cannot be read, and holds it once they can', async () => {
    const first = room({}, await onFile())
    first.post('post-1', ['bot-a'])
    await writeForkPauseAll(true, { by: 'cli' })
    await tables!.crash(['pauseAllRoomHolds.load'])
    const again = room({}, first.db)
    await expect(again.reply('post-1', 'bot-a', '@Bo have a look.')).rejects.toThrow(
      /could not be read/
    )
    expect(again.turnOn('post-1').handedOff).toBeUndefined()
    expect(again.wokenBy(again.turnOn('post-1').operationId)).toEqual([])
    tables!.crashOn.clear()
    expect(await again.reply('post-1', 'bot-a', '@Bo have a look.')).toEqual([])
    expect(countPauseAllRoomHolds()).toBe(1)
  })
})
