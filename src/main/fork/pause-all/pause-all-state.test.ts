// Pause all (BAD-685): the persisted switch against a real folder. A missing file is not paused;
// a file that cannot be parsed is paused; releasing removes the file.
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
import { join } from 'node:path'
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
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from './pause-all-state'

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-'))
  paths.installed = true
  resetForkPauseAllCacheForTests()
})
afterEach(() => {
  rmSync(paths.userData, { recursive: true, force: true })
})

const file = (): string => join(paths.userData, PAUSE_ALL_STATE_FILE_NAME)
const marker = (): string => join(paths.userData, PAUSE_ALL_LATCH_FILE_NAME)

describe('the pause-all switch', () => {
  it('is off with no file and with no app environment', () => {
    expect(isForkPauseAllEngaged()).toBe(false)
    expect(forkPauseAllRefusal()).toBeNull()
    paths.installed = false
    writeFileSync(file(), 'junk')
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('engages, keeps its first time and author, and releases by removing the file', () => {
    const first = writeForkPauseAll(true, { by: 'cli', note: 'window', now: 100 })
    expect(first).toMatchObject({ engaged: true, since: 100, by: 'cli', note: 'window' })
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(isForkPauseAllEngaged()).toBe(true)
    expect(forkPauseAllRefusal()).toContain('Paused by pause-all')
    const again = writeForkPauseAll(true, { by: 'paired', now: 900 })
    expect(again).toMatchObject({ since: 100, by: 'cli', note: 'window' })
    writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
    expect(() => statSync(file())).toThrow()
  })

  it('counts a damaged file as engaged, and resume clears it', () => {
    writeFileSync(file(), '{ broken')
    const state = readForkPauseAll()
    expect(state).toMatchObject({ engaged: true, corrupt: true })
    expect(forkPauseAllRefusal()).toContain('counts as engaged')
    writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('counts a file it cannot read as engaged', () => {
    // A directory where the file belongs: stat works, reading fails.
    rmSync(paths.userData, { recursive: true, force: true })
    paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-'))
    writeFileSync(join(paths.userData, 'x'), '')
    mkdirSync(file())
    expect(readForkPauseAll()).toMatchObject({ engaged: true, corrupt: true })
  })

  it('sees another process engage it, and tells listeners about a change', () => {
    const seen: boolean[] = []
    onForkPauseAllChanged((state) => seen.push(state.engaged))
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: true, since: 5, by: 'cli' }))
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 5 })
    writeForkPauseAll(true, { by: 'app' })
    writeForkPauseAll(false, { by: 'app' })
    expect(seen).toEqual([true, false])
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

  it('writes the switch back when the file is moved away while engaged', () => {
    quiet()
    writeForkPauseAll(true, { by: 'cli', note: 'hold', now: 100 })
    renameSync(file(), join(paths.userData, 'moved.json'))
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 100, by: 'cli', note: 'hold' })
    expect(existsSync(file())).toBe(true)
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('written back'))
  })

  it('writes the switch back when the file is deleted or set off outside resume-all', () => {
    quiet()
    writeForkPauseAll(true, { by: 'cli', now: 100 })
    rmSync(file())
    expect(isForkPauseAllEngaged()).toBe(true)
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: false }))
    expect(isForkPauseAllEngaged()).toBe(true)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ engaged: true, since: 100 })
  })

  it('stays engaged over a restart with the file removed', () => {
    quiet()
    writeForkPauseAll(true, { by: 'cli', now: 100 })
    rmSync(file())
    resetForkPauseAllCacheForTests()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 100, by: 'cli' })
    expect(existsSync(file())).toBe(true)
  })

  it('keeps a marker for a switch engaged by a build that wrote none', () => {
    quiet()
    writeFileSync(file(), JSON.stringify({ version: 1, engaged: true, since: 7, by: 'cli' }))
    expect(isForkPauseAllEngaged()).toBe(true)
    expect(existsSync(marker())).toBe(true)
    rmSync(file())
    resetForkPauseAllCacheForTests()
    expect(readForkPauseAll()).toMatchObject({ engaged: true, since: 7 })
  })

  it('counts a damaged marker as engaged when the switch file is gone', () => {
    writeFileSync(marker(), '{ broken')
    expect(readForkPauseAll()).toMatchObject({ engaged: true, corrupt: true })
    writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('releases on resume-all, before and after a restart, and leaves nothing behind', () => {
    writeForkPauseAll(true, { by: 'cli' })
    writeForkPauseAll(false, { by: 'cli' })
    expect(isForkPauseAllEngaged()).toBe(false)
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
    resetForkPauseAllCacheForTests()
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it('reads off with no file on a host that never engaged it, and writes nothing', () => {
    expect(readForkPauseAll()).toMatchObject({ engaged: false })
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
  })
})
