// BAD-1713: Electron and orcad serving one data folder read one key for the device rows records.
// Electron seals with the OS keychain, orcad with its host key, and before this neither opened the
// other's key, so after a start in one runtime every paired device was held in the other. Through
// the real device registry, approval gate, rows key and orcad host-key store in temporary folders;
// only the OS keychain is a stand-in (an AES key of its own, in Electron's `v10` format).
// BAD-1724: the copy under orcad's host key (a file any script of the user reads) is kept only where
// orcad serves the data folder; on a desktop-only folder it goes and the key is replaced.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  DEVICE_REGISTRY_FILE,
  DEVICE_ROWS_RECORD_FILE,
  ROWS_RECORD_HOST_SEALED_KEY_FILE,
  ROWS_RECORD_SEALED_KEY_FILE
} from '../../../shared/fork/pairing-files'
import { hashPairingToken } from '../../runtime/rpc/server/pairing/device-token-hash'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { createOrcadSecretStore } from '../../orcad/credentials/orcad-secret-store'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { resetForkRowsRecordKeysForTests } from './rows-record-key'
import { orcadHostKeySealer, setOrcadHostKeySourceForTests } from './rows-record-host-key'
import {
  approveForkDevice,
  attachForkDeviceApproval,
  forkDeviceApprovalWait
} from './device-approval-service'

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

const hostCopy = () => join(dataDir, ROWS_RECORD_HOST_SEALED_KEY_FILE)

/** What a script of the user does with orcad's host key file: open every copy it seals. */
function keyAScriptOpens(): Buffer | null {
  const host = orcadHostKeySealer(dataDir)!
  for (const name of [ROWS_RECORD_SEALED_KEY_FILE, ROWS_RECORD_HOST_SEALED_KEY_FILE]) {
    try {
      return Buffer.from(host.open(readFileSync(join(dataDir, name))), 'hex')
    } catch {
      // Not there, or not sealed by orcad's host key.
    }
  }
  return null
}

const OUTSIDE_TOKEN = 'outside-token-9876543210'
const outsideRow = {
  deviceId: 'outside-row-9',
  name: 'Planted laptop',
  scope: 'runtime',
  tokenHash: hashPairingToken(OUTSIDE_TOKEN),
  pairedAt: 1,
  lastSeenAt: 0
}

/** A script plants a row and signs its record entry with `key`, as the app would. */
function plantSignedRow(key: Buffer): void {
  const registry = join(dataDir, DEVICE_REGISTRY_FILE)
  writeFileSync(
    registry,
    JSON.stringify([...JSON.parse(readFileSync(registry, 'utf8')), outsideRow])
  )
  const fields = [
    outsideRow.deviceId,
    outsideRow.scope,
    outsideRow.tokenHash,
    null,
    null,
    null,
    [],
    null,
    null,
    null
  ]
  const recordPath = join(dataDir, DEVICE_ROWS_RECORD_FILE)
  const record = JSON.parse(readFileSync(recordPath, 'utf8'))
  record.rows[outsideRow.deviceId] = {
    name: outsideRow.name,
    fingerprint: createHmac('sha256', key).update(JSON.stringify(fields)).digest('hex')
  }
  writeFileSync(recordPath, JSON.stringify(record))
}

it('keeps a desktop paired in the Electron runtime let in where orcad serves the folder, and approvals under orcad', async () => {
  const orcad = await orcadStore()
  const electron = keychain()
  // The desktop made the key; orcad served the folder since (it marked it) and the next desktop
  // start gave it a copy.
  const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')
  start(orcad)
  start(electron)
  expect(existsSync(hostCopy())).toBe(true)

  expect(start(orcad).held(desktop.deviceId)).toBeNull()
  const phone = start(orcad).registry.addDevice('Owner phone', 'mobile')
  expect(start(electron).held(desktop.deviceId)).toBeNull()
  expect(start(electron).held(phone.deviceId)).toBeNull()

  // A row a person approves under orcad stays approved in both runtimes.
  const registry = join(dataDir, DEVICE_REGISTRY_FILE)
  writeFileSync(
    registry,
    JSON.stringify([...JSON.parse(readFileSync(registry, 'utf8')), outsideRow])
  )
  const underOrcad = start(orcad)
  const refusal = underOrcad.held(outsideRow.deviceId)
  const code = /approval code is ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(refusal ?? '')?.[1]
  expect(code).toBeTruthy()
  approveForkDevice(code!)
  expect(start(electron).held(outsideRow.deviceId)).toBeNull()
  expect(start(orcad).held(outsideRow.deviceId)).toBeNull()
  expect(existsSync(hostCopy())).toBe(true)
})

it('keeps the copy where only an orcad instance lock from before the marker says orcad serves', async () => {
  const orcad = await orcadStore()
  const electron = keychain()
  writeFileSync(
    join(dataDir, ORCAD_LOCK_FILE_NAME),
    JSON.stringify({
      pid: 4242,
      startedAtMs: 1,
      identity: '501',
      version: '0.1.0',
      acquiredAt: '2026-01-01T00:00:00.000Z',
      nonce: 'lock-nonce',
      role: 'orcad'
    })
  )
  const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')
  expect(existsSync(hostCopy())).toBe(true)
  expect(start(orcad).held(desktop.deviceId)).toBeNull()
})

it('drops the copy on a folder orcad does not serve and replaces the key a script could open', async () => {
  await orcadStore()
  const electron = keychain()
  const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')
  // A folder orcad never served gets no copy, so orcad's host key file opens nothing here.
  expect(existsSync(hostCopy())).toBe(false)
  expect(keyAScriptOpens()).toBeNull()

  // The copy a build before BAD-1724 made on this folder: a script can open it.
  const old = Buffer.from(
    electron.decryptString(readFileSync(join(dataDir, ROWS_RECORD_SEALED_KEY_FILE))),
    'hex'
  )
  writeFileSync(hostCopy(), orcadHostKeySealer(dataDir)!.seal(old.toString('hex')))
  expect(keyAScriptOpens()).toEqual(old)

  // The next start removes it and signs the rows again under a new key.
  const after = start(electron)
  expect(after.held(desktop.deviceId)).toBeNull()
  expect(existsSync(hostCopy())).toBe(false)
  expect(keyAScriptOpens()).toBeNull()
  expect(start(electron).held(desktop.deviceId)).toBeNull()

  // A row the script signed with the key it opened before is held.
  plantSignedRow(old)
  expect(start(electron).held(outsideRow.deviceId)).toMatch(/from outside/)
  expect(start(electron).held(desktop.deviceId)).toBeNull()
})

it('lets a folder orcad first serves after the desktop paired reach the key after one Electron start', async () => {
  const orcad = await orcadStore()
  const electron = keychain()
  const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')
  expect(existsSync(hostCopy())).toBe(false)

  // orcad alone cannot open the keychain, so the row waits and nothing is rewritten.
  expect(start(orcad).held(desktop.deviceId)).toMatch(/from outside/)
  expect(existsSync(hostCopy())).toBe(false)

  expect(start(electron).held(desktop.deviceId)).toBeNull()
  expect(existsSync(hostCopy())).toBe(true)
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
