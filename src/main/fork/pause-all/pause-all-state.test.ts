// Pause all (BAD-685): the persisted switch against a real folder. A missing file is not paused;
// a file that cannot be parsed is paused; releasing removes the file. Gates read it from memory
// (BAD-1643): `refreshForkPauseAll` stands in for the watch where a test writes the file itself.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '', installed: true }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => paths.installed
}))

import {
  PAUSE_ALL_LATCH_FILE_NAME,
  PAUSE_ALL_STATE_FILE_NAME,
  forkPauseAllRefusal,
  isForkPauseAllEngaged,
  onForkPauseAllChanged,
  readForkPauseAll,
  refreshForkPauseAll,
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from './pause-all-state'

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-'))
  paths.installed = true
  resetForkPauseAllCacheForTests()
})
afterEach(() => {
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
})

const file = (): string => join(paths.userData, PAUSE_ALL_STATE_FILE_NAME)
const marker = (): string => join(paths.userData, PAUSE_ALL_LATCH_FILE_NAME)

describe('the pause-all switch', () => {
  it('is off with no file and with no app environment', async () => {
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(false)
    expect(forkPauseAllRefusal()).toBeNull()
    paths.installed = false
    writeFileSync(file(), 'junk')
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('engages, keeps its first time and author, and releases by removing the file', async () => {
    const first = await writeForkPauseAll(true, { by: 'cli', note: 'window', now: 100 })
    expect(first).toMatchObject({ engaged: true, since: 100, by: 'cli', note: 'window' })
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(isForkPauseAllEngaged()).toBe(true)
    expect(forkPauseAllRefusal()).toContain('Paused by pause-all')
    const again = await writeForkPauseAll(true, { by: 'paired', now: 900 })
    expect(again).toMatchObject({ since: 100, by: 'cli', note: 'window' })
    await writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
    expect(() => statSync(file())).toThrow()
  })

  it('writes nothing without a full data folder path, where it would land in the working folder (BAD-2313)', async () => {
    const folder = paths.userData
    paths.userData = relative(process.cwd(), folder)
    await expect(writeForkPauseAll(true, { by: 'cli' })).rejects.toThrow('no data folder')
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(true)
    paths.userData = folder
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
  })

  it('takes effect in memory before the files are written', async () => {
    const saved = await writeForkPauseAll(true, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(true)
    await saved
    const released = await writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
    await released
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
  })

  it('counts a damaged file as engaged, and resume clears it', async () => {
    writeFileSync(file(), '{ broken')
    await refreshForkPauseAll()
    const state = readForkPauseAll()
    expect(state).toMatchObject({ engaged: true, corrupt: true })
    expect(forkPauseAllRefusal()).toContain('counts as engaged')
    await writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('counts a file it cannot read as engaged', async () => {
    // A directory where the file belongs: reading fails with something other than "no file".
    mkdirSync(file())
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, corrupt: true })
  })

  it('sees another process engage it, and tells listeners about its own changes', async () => {
    const seen: boolean[] = []
    onForkPauseAllChanged((state) => seen.push(state.engaged))
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: true, since: 5, by: 'cli' }))
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 5 })
    await writeForkPauseAll(true, { by: 'app' })
    await writeForkPauseAll(false, { by: 'app' })
    expect(seen).toEqual([true, false])
  })

  it('does not let a reread that started before a write undo it', async () => {
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: true, since: 5, by: 'cli' }))
    const reread = refreshForkPauseAll()
    const released = await writeForkPauseAll(false, { by: 'cli' })
    await Promise.all([reread, released])
    expect(isForkPauseAllEngaged()).toBe(false)
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(false)
  })
})

// BAD-1445: only a release lets go of the switch.
describe('the pause-all latch', () => {
  const quiet = (): void => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  }
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('writes the switch back when the file is moved away while engaged', async () => {
    quiet()
    await writeForkPauseAll(true, { by: 'cli', note: 'hold', now: 100 })
    renameSync(file(), join(paths.userData, 'moved.json'))
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 100, by: 'cli', note: 'hold' })
    expect(existsSync(file())).toBe(true)
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('written back'))
  })

  it('writes the switch back when the file is deleted or set off outside resume-all', async () => {
    quiet()
    await writeForkPauseAll(true, { by: 'cli', now: 100 })
    rmSync(file())
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(true)
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: false }))
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(true)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ engaged: true, since: 100 })
  })

  it('stays engaged over a restart with the file removed', async () => {
    quiet()
    await writeForkPauseAll(true, { by: 'cli', now: 100 })
    rmSync(file())
    resetForkPauseAllCacheForTests()
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 100, by: 'cli' })
    expect(existsSync(file())).toBe(true)
  })

  it('keeps a marker for a switch engaged by a build that wrote none', async () => {
    quiet()
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: true, since: 7, by: 'cli' }))
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(true)
    expect(existsSync(marker())).toBe(true)
    rmSync(file())
    resetForkPauseAllCacheForTests()
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 7 })
  })

  it('counts a damaged marker as engaged when the switch file is gone', async () => {
    writeFileSync(marker(), '{ broken')
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, corrupt: true })
    await writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('releases on resume-all, before and after a restart, and leaves nothing behind', async () => {
    await writeForkPauseAll(true, { by: 'cli' })
    await writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
    resetForkPauseAllCacheForTests()
    await refreshForkPauseAll()
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('reads off with no file on a host that never engaged it, and writes nothing', async () => {
    await refreshForkPauseAll()
    expect(readForkPauseAll()).toMatchObject({ engaged: false })
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
  })
})
