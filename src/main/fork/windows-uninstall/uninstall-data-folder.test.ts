// BAD-2130: the uninstaller's two app steps run before the preflight that pins the data folder, so
// they looked in the product's folder (Blackfish) and found none of what the app had recorded.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { runAgentHooksUninstallPreflight } from '../../startup/uninstall/agent-hooks-uninstall-preflight'
import { runWslHolderUninstallPreflight } from '../../startup/uninstall/wsl-holder-uninstall-preflight'

const mocks = vi.hoisted(() => ({
  paths: { appData: '', userData: '' },
  exit: vi.fn(),
  removedFrom: ''
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    commandLine: { hasSwitch: () => false },
    getName: () => 'Blackfish',
    setName: () => {},
    getVersion: () => '1.4.322003',
    getPath: (name: 'appData' | 'userData') => mocks.paths[name],
    setPath: (name: 'appData' | 'userData', value: string) => {
      mocks.paths[name] = value
    },
    exit: mocks.exit
  }
}))
vi.mock('../../agent-hooks/installation/managed-agent-hook-controls', () => ({
  removeManagedAgentHooks: async () => {
    mocks.removedFrom = mocks.paths.userData
    return []
  }
}))
vi.mock('../../agent-hooks/installation/opencode-pi-plugin-hook-files', () => ({
  removePluginHookFiles: async () => []
}))

function holderRecord(folder: string): string {
  const path = join(mocks.paths.appData, folder, 'wsl-distro-holders', 'ubuntu.json')
  mkdirSync(join(path, '..'), { recursive: true })
  // Names no process, so releasing it only drops the record.
  writeFileSync(path, '{}')
  return path
}

beforeEach(() => {
  const appData = mkdtempSync(join(tmpdir(), 'fork-uninstall-'))
  mocks.paths = { appData, userData: join(appData, 'Blackfish') }
  mocks.exit.mockReset()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTempDirs([mocks.paths.appData])
})

it("releases the WSL processes recorded in Blackfish's data folder, not stock Orca's", async () => {
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '1')
  const own = holderRecord('Orca Fork')
  const stock = holderRecord('orca')
  expect(runWslHolderUninstallPreflight(['--orca-uninstall-release-wsl-holders'])).toBe(true)
  await vi.waitFor(() => expect(mocks.exit).toHaveBeenCalledWith(0))
  expect(existsSync(own)).toBe(false)
  expect(existsSync(stock)).toBe(true)
})

it("removes agent hooks from Blackfish's data folder", async () => {
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '1')
  expect(runAgentHooksUninstallPreflight(['--orca-uninstall-remove-agent-hooks'])).toBe(true)
  await vi.waitFor(() => expect(mocks.exit).toHaveBeenCalledWith(0))
  expect(mocks.removedFrom).toBe(join(mocks.paths.appData, 'Orca Fork'))
})
