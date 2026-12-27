import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../../runtime/rpc/callers/rpc-caller-identity'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import {
  finishCodexHistoryPasses,
  seedProvider
} from '../../providers/accounts/host-account-pick.test-fixture'

const homeState = vi.hoisted(() => ({ homeDir: '' }))
let previousUserDataPath: string | undefined

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => homeState.homeDir || tmpdir()
}))
vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

describe('an account pick made through the orca CLI (BAD-2143)', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-host-pick-data-'))
    homeState.homeDir = mkdtempSync(join(tmpdir(), 'orca-host-pick-home-'))
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = testState.dir
    mkdirSync(join(homeState.homeDir, '.codex'), { recursive: true })
  })

  afterEach(async () => {
    await finishCodexHistoryPasses()
    await closeTestStores()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(homeState.homeDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each(['claude', 'codex'] as const)("is not saved as a person's %s pick", async (provider) => {
    const accounts = seedProvider(provider)
    await runWithActiveRpcCaller(LOCAL_CLI_RPC_CALLER, () => accounts.select('b'))
    expect(accounts.read()).toEqual({ host: 'b', wsl: {} })
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => accounts.select('a'))
    expect(accounts.read()).toMatchObject({ host: 'a', hostPick: { id: 'a', by: 'person' } })
    // The agent's later pick drops the person's mark with the account it was for.
    await runWithActiveRpcCaller(LOCAL_CLI_RPC_CALLER, () => accounts.select('b'))
    expect(accounts.read()).toEqual({ host: 'b', wsl: {} })
  })
})
