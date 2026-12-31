// The fork's installs on a host with no desktop app: no timer fires and no chat is read.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { installForkHeadlessHost } from './headless-host'
import { readForkApfsCloneSettings } from './apfs-clone/apfs-clone-settings-reader'
import { uninstallForkMcpProfilesForTests } from './mcp-profiles/mcp-profiles-service'
import { uninstallForkAgentProfileLaunchForTests } from './agent-profiles/agent-profile-launch-scope'
import {
  forkIsHeadlessSettingsHost,
  forkMarkHeadlessSettingsHost
} from './settings-cli/settings-cli-headless'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

let userData = ''

afterEach(async () => {
  await closeTestStores()
  forkMarkHeadlessSettingsHost(false)
  uninstallForkMcpProfilesForTests()
  uninstallForkAgentProfileLaunchForTests()
  vi.useRealTimers()
  rmSync(userData, { recursive: true, force: true })
})

describe('installForkHeadlessHost', () => {
  it('marks the host for settings writes and watches the store for the compaction mode', async () => {
    userData = mkdtempSync(join(tmpdir(), 'headless-host-'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    const listeners: ((updates: Record<string, unknown>) => void)[] = []
    const getSettings = vi.fn(() => ({}))
    const store = {
      getSettings,
      onSettingsChanged: (listener: (updates: Record<string, unknown>) => void) => {
        listeners.push(listener)
      }
    }
    expect(forkIsHeadlessSettingsHost()).toBe(false)

    const stop = await installForkHeadlessHost(store, userData)

    expect(forkIsHeadlessSettingsHost()).toBe(true)
    // BAD-2076: the command guards watch the store too, to rewrite the hook script's fallback file.
    expect(listeners).toHaveLength(2)
    // The compaction sweep, the heartbeat (SLRM-2311), which reads its settings when it fires, and
    // the PR babysitter's wait check (SLRM-2386), which reads nothing before a PR is babysat.
    expect(vi.getTimerCount()).toBe(3)
    // Nothing is read until the first sweep or heartbeat is due.
    expect(getSettings).not.toHaveBeenCalled()
    await stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  // BAD-562: worktrees created through `orca serve` cloned nothing because only the desktop
  // entry installed the APFS clone reader.
  it('installs the APFS clone reader on the saved settings of a real store', async () => {
    userData = mkdtempSync(join(tmpdir(), 'headless-host-apfs-'))
    testState.dir = userData
    const saved = createStore()
    saved.updateSettings({ forkApfsCloneFolders: ['vendor/bundle'] })
    await saved.flushAsync()
    await closeTestStores()
    const store = createStore()
    expect(readForkApfsCloneSettings()).toBeNull()

    const stop = await installForkHeadlessHost(store, userData)

    expect(readForkApfsCloneSettings()?.forkApfsCloneFolders).toEqual(['vendor/bundle'])
    store.updateSettings({ forkApfsCloneCheckout: true, forkApfsCloneFolders: [] })
    expect(readForkApfsCloneSettings()).toMatchObject({
      forkApfsCloneCheckout: true,
      forkApfsCloneFolders: []
    })
    await stop()
    expect(readForkApfsCloneSettings()).toBeNull()
  })
})
