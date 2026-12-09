// BAD-1643: gates read the Pause all switch from memory. Through the real install (folder watch
// and 1 s backstop reread): another process's engage reaches this process's gate without any
// reload call, also when the watch drops every event, and a failed watch reads engaged until the
// switch is read again.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeFs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
const watchMode = vi.hoisted(() => ({ mode: 'silent' as 'silent' | 'broken' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => true
}))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof NodeFs>()
  return {
    ...real,
    watch: ((...args: Parameters<typeof real.watch>) => {
      if (watchMode.mode === 'broken') {
        throw Object.assign(new Error('no watches left'), { code: 'ENOSPC' })
      }
      // A watch that drops every event: only the backstop sees a change.
      return real.watch(args[0], { persistent: false }, () => {})
    }) as typeof real.watch
  }
})

import { PAUSE_ALL_STATE_FILE_NAME } from '../../../shared/fork/pause-all-files'
import {
  forkPauseAllRefusal,
  installForkPauseAllState,
  isForkPauseAllEngaged,
  resetForkPauseAllCacheForTests
} from './pause-all-state'

const engagedText = JSON.stringify({ version: 1, engaged: true, since: 5, by: 'cli' })

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-install-'))
  watchMode.mode = 'silent'
  resetForkPauseAllCacheForTests()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  resetForkPauseAllCacheForTests()
  vi.restoreAllMocks()
  rmSync(paths.userData, { recursive: true, force: true })
})

describe('the installed pause-all switch', () => {
  it('reads engaged until its first read lands, then what the file says', async () => {
    const installed = installForkPauseAllState()
    expect(isForkPauseAllEngaged()).toBe(true)
    await installed
    expect(isForkPauseAllEngaged()).toBe(false)
  })

  it("refuses at this process's gate within the backstop after another process engages it", async () => {
    await installForkPauseAllState()
    expect(forkPauseAllRefusal()).toBeNull()
    // A second process (the desktop's backend beside its main process) writes the switch.
    const file = join(paths.userData, PAUSE_ALL_STATE_FILE_NAME)
    const child = spawnSync(
      process.execPath,
      ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[2])', file, engagedText],
      { stdio: 'ignore' }
    )
    expect(child.status).toBe(0)
    await vi.waitFor(() => expect(forkPauseAllRefusal()).toContain('Paused by pause-all'), {
      timeout: 2_500,
      interval: 50
    })
  })

  it('reads engaged while its watch is broken, and the reread still catches a change', async () => {
    watchMode.mode = 'broken'
    await installForkPauseAllState()
    // The watch failed at install: engaged until the switch is read again.
    expect(isForkPauseAllEngaged()).toBe(true)
    await vi.waitFor(() => expect(isForkPauseAllEngaged()).toBe(false), {
      timeout: 2_500,
      interval: 50
    })
    writeFileSync(join(paths.userData, PAUSE_ALL_STATE_FILE_NAME), engagedText)
    await vi.waitFor(() => expect(forkPauseAllRefusal()).toContain('Paused by pause-all'), {
      timeout: 2_500,
      interval: 50
    })
  })
})
