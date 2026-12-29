// BAD-1713: Electron and orcad serving one data folder read one key for the device rows records.
// Electron seals with the OS keychain, orcad with its host key, and before this neither opened the
// other's key, so after a start in one runtime every paired device was held in the other. Through
// the real device registry, approval gate, rows key and orcad host-key store in temporary folders;
// only the OS keychain is a stand-in (an AES key of its own, in Electron's `v10` format).
// BAD-1724: the copy under orcad's host key (a file any script of the user reads) is kept only where
// orcad serves the data folder; on a desktop-only folder it goes and the key is replaced.
// BAD-1752: the desktop and orcad share one folder but never run at once, so an installed serve
// unit for the folder counts as orcad serving it before orcad's first marked start.
import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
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
  DEVICE_ROWS_KEYED_COPY_FILE,
  DEVICE_ROWS_RECORD_FILE,
  ROWS_RECORD_HOST_SEALED_KEY_FILE,
  ROWS_RECORD_ORCAD_SERVES_FILE,
  ROWS_RECORD_SEALED_KEY_FILE
} from '../../../shared/fork/pairing-files'
import { renderServeService } from '../../../cli/runtime/serve/supervision/serve-service-unit'
import { hashPairingToken } from '../../runtime/rpc/server/pairing/device-token-hash'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { createOrcadSecretStore } from '../../orcad/credentials/orcad-secret-store'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { resetForkRowsRecordKeysForTests } from './rows-record-key'
import { setServeUnitHomeForTests } from './rows-record-key-shared-folder'
import { testKeychain } from './rows-record-keychain.test-fixture'
import { orcadHostKeySealer, setOrcadHostKeySourceForTests } from './rows-record-host-key'
import {
  approveForkDevice,
  attachForkDeviceApproval,
  forkDeviceApprovalWait
} from './device-approval-service'

const MACHINE = '0123456789abcdef0123456789abcdef'
let dataDir: string
let keyDir: string
let home: string

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'fork-rows-runtimes-data-'))
  keyDir = mkdtempSync(join(tmpdir(), 'fork-rows-runtimes-orcad-'))
  home = mkdtempSync(join(tmpdir(), 'fork-rows-runtimes-home-'))
  setServeUnitHomeForTests(home)
  setOrcadHostKeySourceForTests({ keyDir, machineIdentity: () => MACHINE })
  setIdleRecoveryDesktopNotifier(() => {})
  vi.useFakeTimers({ toFake: ['performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  setIdleRecoveryDesktopNotifier(null)
  setOrcadHostKeySourceForTests(null)
  setServeUnitHomeForTests(null)
  _resetSecretStoreForTests()
  vi.restoreAllMocks()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(keyDir, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

/** What `orca serve service install` writes on this host for the data folder `folder`. */
function installServeUnit(folder: string): void {
  const unit = renderServeService({
    platform: process.platform,
    homeDir: home,
    systemdUnitDir: join(home, '.config', 'systemd', 'user'),
    command: '/opt/orca/bin/orca',
    userDataPath: folder,
    defaultUserDataPath: folder,
    path: '/usr/bin:/bin'
  })
  mkdirSync(dirname(unit.unitPath), { recursive: true })
  writeFileSync(unit.unitPath, unit.content)
}

const keychain = testKeychain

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
    revokeMobileDevice: async (id: string) => ({ revoked: registry.removeDevice(id) }),
    revokeRuntimeAccess: (id: string) => registry.removeDevice(id)
  }
  attachForkDeviceApproval(server, {
    userDataPath: dataDir,
    runtime: {
      parts: {
        host: { requireStore: () => ({ getSettings: () => ({ forkDeviceApproval: false }) }) }
      }
    }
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
  expect(start(orcad).held(desktop.deviceId)).toMatch(/could not read the key/)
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
  expect(start(keychain()).held(desktop.deviceId)).toMatch(/could not read the key/)
})

// BAD-1728: a roll-forward from a build before BAD-1676, which rewrote the record unkeyed beside the
// key. The keyed copy (which that build never touches) keeps the rows it vouches for, once.
it('keeps the rows of the keyed copy after an older build rewrote the record unkeyed', async () => {
  const orcad = await orcadStore()
  const desktop = start(orcad).registry.addDevice('Owner desktop', 'runtime')
  expect(existsSync(join(dataDir, DEVICE_ROWS_KEYED_COPY_FILE))).toBe(true)
  // The older build ran: its record is unkeyed, and a row came into the file from outside.
  writeFileSync(join(dataDir, DEVICE_ROWS_RECORD_FILE), JSON.stringify({ rows: {} }))
  const devicesFile = join(dataDir, DEVICE_REGISTRY_FILE)
  const rows = JSON.parse(readFileSync(devicesFile, 'utf8')) as { deviceId: string }[]
  writeFileSync(devicesFile, JSON.stringify([...rows, { ...rows[0], deviceId: 'planted' }]))

  const after = start(orcad)
  expect(after.held(desktop.deviceId)).toBeNull()
  expect(after.held('planted')).toMatch(/from outside/)
  // Once: the record is keyed again, so the next start reads it as it always does.
  expect(JSON.parse(readFileSync(join(dataDir, DEVICE_ROWS_RECORD_FILE), 'utf8')).version).toBe(2)
  expect(start(orcad).held(desktop.deviceId)).toBeNull()
})

// BAD-1752: the desktop sealed the key, then orcad started on the same folder for the first time
// with the marker. Before, that desktop start saw no marker (the desktop's own lock is removed on
// exit), dropped the copy, and orcad held every paired device as added from outside.
it.skipIf(process.platform === 'win32')(
  'lets orcad open a desktop-sealed key on a folder its installed serve unit serves, before orcad marked it',
  async () => {
    const orcad = await orcadStore()
    const electron = keychain()
    installServeUnit(dataDir)
    const desktop = start(electron).registry.addDevice('Owner desktop', 'runtime')
    expect(existsSync(join(dataDir, ROWS_RECORD_ORCAD_SERVES_FILE))).toBe(false)
    expect(existsSync(hostCopy())).toBe(true)

    // Another desktop start keeps the key and its copy (no replacement), then orcad opens it.
    const sealed = readFileSync(join(dataDir, ROWS_RECORD_SEALED_KEY_FILE))
    expect(start(electron).held(desktop.deviceId)).toBeNull()
    expect(readFileSync(join(dataDir, ROWS_RECORD_SEALED_KEY_FILE))).toEqual(sealed)
    expect(existsSync(hostCopy())).toBe(true)
    expect(start(orcad).held(desktop.deviceId)).toBeNull()
    expect(start(electron).held(desktop.deviceId)).toBeNull()
  }
)

it.skipIf(process.platform === 'win32')(
  'gives no copy for a serve unit of another data folder',
  async () => {
    await orcadStore()
    installServeUnit(join(dataDir, 'other-profile'))
    start(keychain()).registry.addDevice('Owner desktop', 'runtime')
    expect(existsSync(hostCopy())).toBe(false)
  }
)

it('says in the refusal and the log that the key could not be read, and how to recover', async () => {
  const orcad = await orcadStore()
  const desktop = start(keychain()).registry.addDevice('Owner desktop', 'runtime')
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

  const refusal = start(orcad).held(desktop.deviceId)
  expect(refusal).toMatch(/could not read the key of its device rows records/)
  expect(refusal).toMatch(/start the desktop app on this host once/)
  expect(refusal).not.toMatch(/from outside the app/)
  const logged = errors.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
  expect(logged).toMatch(
    /Holding every row of the device file for approval \(Owner desktop\).*sealed by a store this run cannot open.*start the desktop app/
  )
})
