// BAD-1713: Electron and orcad serving one data folder read one key for the device rows records.
// Electron seals with the OS keychain, orcad with its host key, and before this neither opened the
// other's key, so after a start in one runtime every paired device was held in the other. Through
// the real device registry, approval gate, rows key and orcad host-key store in temporary folders;
// only the OS keychain is a stand-in (an AES key of its own, in Electron's `v10` format).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  ROWS_RECORD_HOST_SEALED_KEY_FILE,
  ROWS_RECORD_SEALED_KEY_FILE
} from '../../../shared/fork/pairing-files'
import { createOrcadSecretStore } from '../../orcad/credentials/orcad-secret-store'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { resetForkRowsRecordKeysForTests } from './rows-record-key'
import { setOrcadHostKeySourceForTests } from './rows-record-host-key'
import { attachForkDeviceApproval, forkDeviceApprovalWait } from './device-approval-service'

const MACHINE = '0123456789abcdef0123456789abcdef'
let dataDir: string
let keyDir: string

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'fork-rows-runtimes-data-'))
  keyDir = mkdtempSync(join(tmpdir(), 'fork-rows-runtimes-orcad-'))
  setOrcadHostKeySourceForTests({ keyDir, machineIdentity: () => MACHINE })
  setIdleRecoveryDesktopNotifier(() => {})
  vi.useFakeTimers({ toFake: ['performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  setIdleRecoveryDesktopNotifier(null)
  setOrcadHostKeySourceForTests(null)
  _resetSecretStoreForTests()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(keyDir, { recursive: true, force: true })
})

/** The OS keychain as Electron's safeStorage uses it: one key, never readable by orcad. */
function keychain(): SecretStore {
  const key = randomBytes(32)
  const prefix = Buffer.from('v10')
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => {
      const iv = randomBytes(16)
      const cipher = createCipheriv('aes-256-cbc', key, iv)
      return Buffer.concat([prefix, iv, cipher.update(text, 'utf8'), cipher.final()])
    },
    decryptString: (sealed) => {
      if (!sealed.subarray(0, 3).equals(prefix)) {
        throw new Error('not sealed by the keychain')
      }
      const decipher = createDecipheriv('aes-256-cbc', key, sealed.subarray(3, 19))
      return Buffer.concat([decipher.update(sealed.subarray(19)), decipher.final()]).toString()
    },
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

/** orcad's real headless store, its key record in `keyDir` as orcad keeps it in ~/.orca. */
async function orcadStore(): Promise<SecretStore> {
  const store = createOrcadSecretStore(() => {})
  expect(await store.prepare({ keyDir, machineIdentity: () => MACHINE })).toBe(true)
  return store
}

/** One start of the server on the data folder, with `store` as its secret store. */
function start(store: SecretStore) {
  setSecretStore(store)
  resetForkRowsRecordKeysForTests()
  const registry = new DeviceRegistry(dataDir)
  const server = {
    getDeviceRegistry: () => registry,
    revokeMobileDevice: async (id: string) => registry.removeDevice(id),
    revokeRuntimeAccess: (id: string) => registry.removeDevice(id)
  }
  attachForkDeviceApproval(server, {
    userDataPath: dataDir,
    runtime: { requireStore: () => ({ getSettings: () => ({ forkDeviceApproval: false }) }) }
  })
  const held = (deviceId: string): string | null =>
    forkDeviceApprovalWait(server, registry.getDevice(deviceId)!, 'worktree.list')
  return { registry, held }
}

it('keeps a desktop paired in the Electron runtime let in when orcad serves the folder next', async () => {
  const orcad = await orcadStore()
  const electron = keychain()
  const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')

  expect(start(orcad).held(desktop.deviceId)).toBeNull()
  expect(start(electron).held(desktop.deviceId)).toBeNull()
  expect(start(orcad).held(desktop.deviceId)).toBeNull()
})

it('lets a key from a build before the copy reach orcad after one Electron start', async () => {
  const orcad = await orcadStore()
  const electron = keychain()
  const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')
  // The data folder as the build before the copy left it: only the keychain sealed the key.
  rmSync(join(dataDir, ROWS_RECORD_HOST_SEALED_KEY_FILE))

  // orcad alone cannot open the keychain, so the row waits and nothing is rewritten.
  expect(start(orcad).held(desktop.deviceId)).toMatch(/from outside/)
  expect(existsSync(join(dataDir, ROWS_RECORD_HOST_SEALED_KEY_FILE))).toBe(false)

  expect(start(electron).held(desktop.deviceId)).toBeNull()
  expect(start(orcad).held(desktop.deviceId)).toBeNull()
})

it('opens a key orcad sealed in the Electron runtime', async () => {
  const orcad = await orcadStore()
  const desktop = start(orcad).registry.addDevice('Owner desktop', 'runtime')
  expect(existsSync(join(dataDir, ROWS_RECORD_SEALED_KEY_FILE))).toBe(true)

  expect(start(keychain()).held(desktop.deviceId)).toBeNull()
  expect(existsSync(join(dataDir, ROWS_RECORD_HOST_SEALED_KEY_FILE))).toBe(false)
})

it('still holds every row when no store of this host opens the key', async () => {
  const desktop = start(keychain()).registry.addDevice('Owner desktop', 'runtime')
  // Another keychain (another login), and no orcad record on this host: nothing opens it.
  setOrcadHostKeySourceForTests({ keyDir: join(keyDir, 'none'), machineIdentity: () => MACHINE })
  expect(start(keychain()).held(desktop.deviceId)).toMatch(/from outside/)
})
