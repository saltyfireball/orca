// BAD-1619: a row written into bot-share-devices.json from outside the app does not sign in after a
// restart until a person approves it in Device approval, and raises a notice naming the device and
// the bot. Through the real share device store in a temporary data folder, the real keyed-socket
// sign-in (MobileSocketWiring, E2EE v2) and the Device approval actions; only the desktop notifier is
// a recorder.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import type { WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  encodeDeviceProofMessage,
  type DeviceProofPurpose
} from '../../../shared/remote-runtime/pairing/device-key-proof'
import { generateKeyPair } from '../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { BotShareDeviceStore } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { BOT_SHARE_DEVICES_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import { botSharedWithAccount } from '../../bots/team-share/bot-share-access'
import { SimulatedMobileE2EEV2Peer } from '../../runtime/mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer'
import {
  MobileSocketWiring,
  type MobileSocketTransport
} from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { PAIRING_FILES, BOT_SHARE_ROWS_RECORD_FILE } from '../../../shared/fork/pairing-files'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { forkBotShareRowsRead } from './bot-share-rows-record'
import { resetForkRowsRecordKeysForTests } from './rows-record-key'
import {
  approveForkDevice,
  attachForkDeviceApproval,
  denyForkDevice,
  listForkPairedDevices
} from './device-approval-service'

class FakeSocket {
  readonly OPEN = 1
  readyState = this.OPEN
  bufferedAmount = 0
  readonly sent: (string | Buffer)[] = []
  readonly send = vi.fn((data: string | Buffer) => this.sent.push(data))
  readonly close = vi.fn()
  readonly terminate = vi.fn()
}

class FakeTransport implements MobileSocketTransport {
  private handler: Parameters<MobileSocketTransport['onMessage']>[0] | null = null
  readonly setClientId = vi.fn()
  readonly terminateClientConnections = vi.fn(() => 0)
  onMessage(handler: Parameters<MobileSocketTransport['onMessage']>[0]): void {
    this.handler = handler
  }
  onConnectionClose(): void {}
  receive(ws: FakeSocket, message: string): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring only sends, closes and reads OPEN/readyState/bufferedAmount.
    this.handler?.(message, vi.fn(), ws as unknown as WebSocket)
  }
}

const desktop = generateKeyPair()
const BOTS = [
  {
    id: 'bot-1',
    name: 'Harbor Helper',
    shares: [
      {
        kind: 'account' as const,
        shareId: 'share-alice',
        accountId: 'acct-alice',
        name: 'Alice Example',
        email: 'alice@example.com',
        addedAt: 1
      }
    ]
  }
]

let dir: string
let notices: { title: string; body: string }[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-bot-share-rows-'))
  notices = []
  setIdleRecoveryDesktopNotifier((title, body) => {
    notices.push({ title, body })
  })
})

afterEach(() => {
  setIdleRecoveryDesktopNotifier(null)
  rmSync(dir, { recursive: true, force: true })
})

/** One start of the app: the approval hook, then the stores as the server makes them. */
function start() {
  // Each call is a start of the app: the records' key is read again.
  resetForkRowsRecordKeysForTests()
  let shares: BotShareDeviceStore | null = null
  const registry = new DeviceRegistry(dir)
  attachForkDeviceApproval(
    {
      getDeviceRegistry: () => registry,
      getBotShareDevices: () => shares,
      revokeMobileDevice: async (id: string) => ({ revoked: registry.removeDevice(id) }),
      revokeRuntimeAccess: (id: string) => registry.removeDevice(id)
    },
    {
      userDataPath: dir,
      runtime: {
        parts: {
          host: { requireStore: () => ({ getSettings: () => ({ forkDeviceApproval: false }) }) },
          bots: { records: { list: () => BOTS } }
        }
      }
    }
  )
  shares = new BotShareDeviceStore(dir, (grant) => botSharedWithAccount(BOTS, grant))
  return { registry, shares }
}

/** A keyed sign-in over the real socket wiring; returns the host's verdict. */
function signIn(app: ReturnType<typeof start>, deviceId: string, key: nacl.SignKeyPair) {
  const transport = new FakeTransport()
  const wiring = new MobileSocketWiring({
    deviceRegistry: app.registry,
    e2eeKeypair: {
      publicKey: desktop.publicKey,
      secretKey: desktop.secretKey,
      publicKeyB64: Buffer.from(desktop.publicKey).toString('base64')
    },
    onText: vi.fn(),
    onBinary: vi.fn(),
    onClose: vi.fn(),
    onReady: vi.fn(),
    botShareDevices: app.shares
  })
  wiring.attachTransport(transport, () => ({ transport: 'direct' }))
  const ws = new FakeSocket()
  const peer = new SimulatedMobileE2EEV2Peer(nacl.box.keyPair(), desktop.publicKey, null)
  transport.receive(ws, JSON.stringify(peer.hello))
  expect(peer.acceptReady(JSON.parse(String(ws.sent[0])))).toBe(true)
  const hash = peer.transcriptHashB64
  const proof = (purpose: DeviceProofPurpose) =>
    Buffer.from(
      nacl.sign.detached(
        encodeDeviceProofMessage(purpose, Buffer.from(hash, 'base64')),
        key.secretKey
      )
    ).toString('base64')
  transport.receive(
    ws,
    peer.sealText(
      JSON.stringify({
        type: 'e2ee_auth',
        v: 2,
        transcriptHashB64: hash,
        deviceId,
        deviceProofB64: proof('auth')
      })
    )
  )
  return JSON.parse(peer.openText(String(ws.sent[1]))!) as { type: string }
}

const file = () => join(dir, BOT_SHARE_DEVICES_FILENAME)

/** What a script does: add a row with a share's bot and account and its own fresh key. */
function writeRowOutside(deviceId: string, key: nacl.SignKeyPair): void {
  let devices: unknown[] = []
  try {
    devices = (JSON.parse(readFileSync(file(), 'utf8')) as { devices: unknown[] }).devices
  } catch {
    // No file yet.
  }
  const row = {
    deviceId,
    botId: 'bot-1',
    accountId: 'acct-alice',
    name: 'Alice Example',
    scope: 'runtime',
    devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64'),
    pairedAt: 1
  }
  writeFileSync(file(), JSON.stringify({ v: 1, devices: [...devices, row] }))
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

describe('bot-share-devices.json written from outside the app (BAD-1619)', () => {
  it('holds a row added from outside until a person approves it in Device approval', async () => {
    // The first start records the rows it found (none) before anything else happens.
    await forkBotShareRowsRead(start().shares)
    const key = nacl.sign.keyPair()
    writeRowOutside('outside-share-1', key)

    const app = start()
    await forkBotShareRowsRead(app.shares)
    expect(signIn(app, 'outside-share-1', key).type).toBe('e2ee_error')
    const listed = listForkPairedDevices().devices.find((d) => d.deviceId === 'outside-share-1')
    expect(listed).toMatchObject({ status: 'waiting', scope: 'runtime' })
    expect(listed?.name).toMatch(/Alice Example.*Harbor Helper/)
    await flush()
    expect(notices.map((notice) => notice.body)).toEqual([
      expect.stringMatching(/Alice Example.*Harbor Helper/)
    ])

    await approveForkDevice(listed!.code!)
    expect(signIn(app, 'outside-share-1', key).type).toBe('e2ee_authenticated')
    expect(listForkPairedDevices().devices.map((d) => d.deviceId)).not.toContain('outside-share-1')
    // Approved, it is the app's own across a restart.
    const again = start()
    await forkBotShareRowsRead(again.shares)
    expect(signIn(again, 'outside-share-1', key).type).toBe('e2ee_authenticated')
  })

  it('keeps a row the app wrote itself working across a restart, with no notice', async () => {
    const first = start()
    await forkBotShareRowsRead(first.shares)
    const key = nacl.sign.keyPair()
    const device = await first.shares.add({
      botId: 'bot-1',
      accountId: 'acct-alice',
      scope: 'runtime',
      devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
    })
    expect(signIn(first, device.deviceId, key).type).toBe('e2ee_authenticated')
    const again = start()
    // BAD-1652: until the record is read at the start, every row waits.
    expect(signIn(again, device.deviceId, key).type).toBe('e2ee_error')
    await forkBotShareRowsRead(again.shares)
    expect(signIn(again, device.deviceId, key).type).toBe('e2ee_authenticated')
    await flush()
    expect(notices).toEqual([])
  })

  it('holds an app-written row whose key was swapped on disk, and a deny removes it', async () => {
    await forkBotShareRowsRead(start().shares)
    const first = start()
    await forkBotShareRowsRead(first.shares)
    const own = nacl.sign.keyPair()
    const device = await first.shares.add({
      botId: 'bot-1',
      accountId: 'acct-alice',
      scope: 'runtime',
      devicePublicKeyB64: Buffer.from(own.publicKey).toString('base64')
    })
    const swapped = nacl.sign.keyPair()
    const onDisk = JSON.parse(readFileSync(file(), 'utf8')) as {
      devices: { devicePublicKeyB64: string }[]
    }
    onDisk.devices[0].devicePublicKeyB64 = Buffer.from(swapped.publicKey).toString('base64')
    writeFileSync(file(), JSON.stringify(onDisk))

    const app = start()
    await forkBotShareRowsRead(app.shares)
    expect(signIn(app, device.deviceId, swapped).type).toBe('e2ee_error')
    await denyForkDevice(device.deviceId)
    expect(app.shares.get(device.deviceId)).toBeNull()
    expect((JSON.parse(readFileSync(file(), 'utf8')) as { devices: unknown[] }).devices).toEqual([])
  })

  // BAD-2069: a phone that accepted with its own sign-in reaches chat only; without that mark its row
  // reads as a computer's.
  it("holds a signed-in phone's row whose sign-in was taken off on disk", async () => {
    const first = start()
    await forkBotShareRowsRead(first.shares)
    const key = nacl.sign.keyPair()
    const device = await first.shares.add({
      botId: 'bot-1',
      accountId: 'acct-alice',
      scope: 'mobile',
      devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64'),
      accountPhone: { accountId: 'acct-alice', sessionId: 'session-1', phoneKey: 'phone-key-1' }
    })
    const again = start()
    await forkBotShareRowsRead(again.shares)
    expect(signIn(again, device.deviceId, key).type).toBe('e2ee_authenticated')

    const onDisk = JSON.parse(readFileSync(file(), 'utf8')) as {
      devices: { scope: string; accountPhone?: unknown }[]
    }
    onDisk.devices[0].scope = 'mobile'
    delete onDisk.devices[0].accountPhone
    writeFileSync(file(), JSON.stringify(onDisk))

    const app = start()
    await forkBotShareRowsRead(app.shares)
    expect(app.shares.get(device.deviceId)?.accountPhone).toBeUndefined()
    expect(signIn(app, device.deviceId, key).type).toBe('e2ee_error')
  })

  it('the command guard names the share rows record', () => {
    expect(PAIRING_FILES).toContain(BOT_SHARE_ROWS_RECORD_FILE)
    expect(PAIRING_FILES).toContain(BOT_SHARE_DEVICES_FILENAME)
  })

  // BAD-1676: the record is keyed, and no record vouches for nobody.
  it('holds every share row, the app-written one too, when the record was removed', async () => {
    const first = start()
    await forkBotShareRowsRead(first.shares)
    const own = nacl.sign.keyPair()
    const device = await first.shares.add({
      botId: 'bot-1',
      accountId: 'acct-alice',
      scope: 'runtime',
      devicePublicKeyB64: Buffer.from(own.publicKey).toString('base64')
    })
    const outside = nacl.sign.keyPair()
    writeRowOutside('outside-share-2', outside)
    rmSync(join(dir, BOT_SHARE_ROWS_RECORD_FILE))

    const app = start()
    await forkBotShareRowsRead(app.shares)
    expect(signIn(app, 'outside-share-2', outside).type).toBe('e2ee_error')
    expect(signIn(app, device.deviceId, own).type).toBe('e2ee_error')
    await flush()
    expect(notices.map((notice) => notice.body)).toEqual([
      expect.stringMatching(/record .* was missing/)
    ])
  })

  it('holds a share row whose record entry was written from outside without the key', async () => {
    await forkBotShareRowsRead(start().shares)
    const outside = nacl.sign.keyPair()
    writeRowOutside('outside-share-3', outside)
    const recordPath = join(dir, BOT_SHARE_ROWS_RECORD_FILE)
    const record = JSON.parse(readFileSync(recordPath, 'utf8')) as { rows: Record<string, unknown> }
    const fields = [
      'outside-share-3',
      'bot-1',
      'acct-alice',
      'runtime',
      Buffer.from(outside.publicKey).toString('base64'),
      null,
      null,
      null
    ]
    record.rows['outside-share-3'] = {
      name: 'outside-share-3',
      fingerprint: createHash('sha256').update(JSON.stringify(fields)).digest('hex')
    }
    writeFileSync(recordPath, JSON.stringify(record))

    const app = start()
    await forkBotShareRowsRead(app.shares)
    expect(signIn(app, 'outside-share-3', outside).type).toBe('e2ee_error')
  })
})
