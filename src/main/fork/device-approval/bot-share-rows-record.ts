// BAD-1619 (FORK.md "The device file needs a person too"): the bot share device store reads
// bot-share-devices.json once at start and lets in any row whose bot and account match a share on
// the bot's list, so a row written there from outside was a teammate device no person approved. As
// BAD-1579 does for orca-devices.json, the app records each share row it writes
// (fork-bot-share-device-rows.json); a row read at start that the record does not match is held:
// it signs in as nothing until a person approves it in Device approval, and one notice names it.
// The store alone writes its file (whole, from memory), so the record mirrors the rows it saves.
// BAD-1676: keyed as the device record is (checkRowsAtStart): a missing record or one that fails its
// key holds every row, and the first start with the key adopts what the old record vouched for once.
// Keep electron out of this file: orcad loads the store.
import { dirname, join } from 'node:path'
import type {
  BotShareDevice,
  BotShareDeviceStore
} from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { BOT_SHARE_ROWS_RECORD_FILE } from '../../../shared/fork/pairing-files'
import { readRowsRecordAsync, updateRowsRecordAsync } from './device-rows-record'
import {
  checkRowsWithKeyedCopy,
  forkTraceRolledForward,
  keepKeyedCopyAsync,
  keyedCopyPath
} from './rows-record-keyed-copy'
import {
  forkRowsRecordKey,
  keyedFingerprint,
  type RecordedRow,
  type RowsRecordKey
} from './rows-record-key'
import { logRowsHeldWithoutKey } from './rows-record-key-shared-folder'

/** `unvouched`: the record was missing or failed its key. */
type HeldNotice = (rows: readonly BotShareDevice[], kind: 'appeared' | 'unvouched') => void
// Set by attachForkDeviceApproval, which knows the bots' names.
let notifyHeld: HeldNotice = () => {}
let nameOf: (row: BotShareDevice) => string = (row) => `a teammate's device on bot ${row.botId}`

export function setForkBotShareRowsNotice(
  notice: HeldNotice,
  name: (row: BotShareDevice) => string
): void {
  notifyHeld = notice
  nameOf = name
}

/** How Device approval and the notice name a held row: the teammate, the device and the bot. */
export function forkBotShareRowName(row: BotShareDevice): string {
  return nameOf(row)
}

/** What lets a row in: a swapped key, grant, parent or Relay binding is not the row the app wrote.
 *  BAD-2069: nor is a signed-in phone's row without its sign-in, which would have a computer's rights. */
function fieldsOf(row: BotShareDevice): unknown[] {
  return [
    row.deviceId,
    row.botId,
    row.accountId,
    row.scope,
    row.devicePublicKeyB64,
    row.parentDeviceId ?? null,
    row.shareId ?? null,
    row.relayBinding ?? null,
    // Only when there, so every other row keeps the fingerprint it was recorded with.
    ...(row.accountPhone
      ? [[row.accountPhone.accountId, row.accountPhone.sessionId, row.accountPhone.phoneKey]]
      : [])
  ]
}

class BotShareRowsRecord {
  private readonly held = new Set<string>()
  /** BAD-1652: the record is read off the main thread. Until that read is done every row is
   *  held, so none from outside the app passes before it is checked. */
  private reading: Promise<void> | null = null

  private readonly key: RowsRecordKey

  constructor(private readonly path: string) {
    this.key = forkRowsRecordKey(dirname(path))
  }

  private recorded(row: BotShareDevice): RecordedRow {
    return { name: row.deviceId, fingerprint: keyedFingerprint(this.key.key!, fieldsOf(row)) }
  }

  /** Resolves once the start's read of the record is done. */
  async read(): Promise<void> {
    await this.reading
  }

  isHeld(deviceId: string): boolean {
    return this.reading !== null || this.held.has(deviceId)
  }

  /** At start: no record yet records every row (the upgrade); otherwise unmatched rows wait. */
  loaded(devices: readonly BotShareDevice[]): void {
    const reading = this.check(devices).catch((error: unknown) => {
      // Why: a record that cannot be read vouches for nobody; every row waits for a person.
      console.error('[device-rows] Could not read the record of bot share rows:', error)
      for (const row of devices) {
        this.held.add(row.deviceId)
      }
    })
    const done = reading.then(() => {
      if (this.reading === done) {
        this.reading = null
      }
    })
    this.reading = done
  }

  private async check(devices: readonly BotShareDevice[]): Promise<void> {
    const read = await readRowsRecordAsync(this.path)
    const copy = await readRowsRecordAsync(keyedCopyPath(this.path))
    const check = checkRowsWithKeyedCopy(
      read,
      devices,
      this.key,
      fieldsOf,
      (row) => row.deviceId,
      copy
    )
    if (check.rolledForward !== undefined) {
      forkTraceRolledForward('bot-share', check.rolledForward, check.held.length)
    }
    await keepKeyedCopyAsync(this.path, read, copy)
    for (const row of check.held) {
      this.held.add(row.deviceId)
    }
    if (check.held.length > 0) {
      notifyHeld(check.held, check.unvouched ? 'unvouched' : 'appeared')
    }
    logRowsHeldWithoutKey(
      this.key,
      'the shared bot device file',
      check.held.map((row) => row.deviceId)
    )
    if (check.write) {
      const write = check.write
      await updateRowsRecordAsync(this.path, this.key, () => write)
    }
  }

  /** Before the store writes `next`: the record is its rows, less the held ones. Resolves once
   *  the record is on disk (or failed, logged), after the start's read. */
  async saving(next: readonly BotShareDevice[]): Promise<void> {
    await this.reading
    const kept = new Set(next.map((row) => row.deviceId))
    for (const id of this.held) {
      if (!kept.has(id)) {
        this.held.delete(id)
      }
    }
    await updateRowsRecordAsync(
      this.path,
      this.key,
      () =>
        new Map(
          next
            .filter((row) => !this.held.has(row.deviceId))
            .map((row) => [row.deviceId, this.recorded(row)])
        )
    )
  }

  /** A person approved it in Device approval: the app's own row from now on (after the start's
   *  read, so that read cannot hold it again). Resolves whether the record is on disk; until it
   *  is, a restart holds the row again. */
  async approve(row: BotShareDevice): Promise<boolean> {
    await this.reading
    this.held.delete(row.deviceId)
    return updateRowsRecordAsync(this.path, this.key, (current) =>
      current.set(row.deviceId, this.recorded(row))
    )
  }
}

const records = new WeakMap<BotShareDeviceStore, BotShareRowsRecord>()

/** Hook in BotShareDeviceStore's constructor, once its file's rows are in memory. */
export function forkBotShareRowsLoaded(
  store: BotShareDeviceStore,
  storePath: string,
  devices: readonly BotShareDevice[],
  readable: boolean
): void {
  const record = new BotShareRowsRecord(join(dirname(storePath), BOT_SHARE_ROWS_RECORD_FILE))
  records.set(store, record)
  if (readable) {
    record.loaded(devices)
  }
}

/** Hook in BotShareDeviceStore.save, awaited before the write. */
export async function forkBotShareRowsSaving(
  store: BotShareDeviceStore,
  next: readonly BotShareDevice[]
): Promise<void> {
  await records.get(store)?.saving(next)
}

/** Resolves once the store's record was read at its start: until then every row is held. */
export async function forkBotShareRowsRead(store: BotShareDeviceStore): Promise<void> {
  await records.get(store)?.read()
}

/** True while the row came from outside the app and no person has approved it. */
export function forkBotShareRowHeld(store: BotShareDeviceStore, deviceId: string): boolean {
  return records.get(store)?.isHeld(deviceId) ?? false
}

export async function forkApproveBotShareRow(
  store: BotShareDeviceStore,
  row: BotShareDevice
): Promise<boolean> {
  return (await records.get(store)?.approve(row)) ?? true
}
