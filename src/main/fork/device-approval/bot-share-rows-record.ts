// BAD-1619 (FORK.md "The device file needs a person too"): the bot share device store reads
// bot-share-devices.json once at start and lets in any row whose bot and account match a share on
// the bot's list, so a row written there from outside was a teammate device no person approved. As
// BAD-1579 does for orca-devices.json, the app records each share row it writes
// (fork-bot-share-device-rows.json); a row read at start that the record does not match is held:
// it signs in as nothing until a person approves it in Device approval, and one notice names it.
// The store alone writes its file (whole, from memory), so the record mirrors the rows it saves.
// Keep electron out of this file: orcad loads the store.
import type { BotShareDeviceStore } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type {
  BotShareDevice,
  BotShareDeviceStore
} from '../../runtime/rpc/server/pairing/bot-share-device-store'
import { BOT_SHARE_ROWS_RECORD_FILE } from '../../../shared/fork/pairing-files'
import { readRowsRecordAsync, updateRowsRecordAsync, type RecordedRow } from './device-rows-record'

type HeldNotice = (rows: readonly BotShareDevice[]) => void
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

/** What lets a row in: a swapped key, grant, parent or Relay binding is not the row the app wrote. */
function fingerprint(row: BotShareDevice): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.deviceId,
        row.botId,
        row.accountId,
        row.scope,
        row.devicePublicKeyB64,
        row.parentDeviceId ?? null,
        row.shareId ?? null,
        row.relayBinding ?? null
      ])
    )
    .digest('hex')
}

function recorded(row: BotShareDevice): RecordedRow {
  return { name: row.deviceId, fingerprint: fingerprint(row) }
}

class BotShareRowsRecord {
  private readonly held = new Set<string>()
  /** BAD-1652: the record is read off the main thread. Until that read is done every row is
   *  held, so none from outside the app passes before it is checked. */
  private reading: Promise<void> | null = null

  constructor(private readonly path: string) {}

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
    const rows = await readRowsRecordAsync(this.path)
    if (rows === null) {
      await updateRowsRecordAsync(
        this.path,
        () => new Map(devices.map((row) => [row.deviceId, recorded(row)]))
      )
      return
    }
    const strangers = devices.filter(
      (row) => rows.get(row.deviceId)?.fingerprint !== fingerprint(row)
    )
    for (const row of strangers) {
      this.held.add(row.deviceId)
    }
    if (strangers.length > 0) {
      notifyHeld(strangers)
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
      () =>
        new Map(
          next
            .filter((row) => !this.held.has(row.deviceId))
            .map((row) => [row.deviceId, recorded(row)])
        )
    )
  }

  /** A person approved it in Device approval: the app's own row from now on (after the start's
   *  read, so that read cannot hold it again). Resolves whether the record is on disk; until it
   *  is, a restart holds the row again. */
  async approve(row: BotShareDevice): Promise<boolean> {
    await this.reading
    this.held.delete(row.deviceId)
    return updateRowsRecordAsync(this.path, (current) => current.set(row.deviceId, recorded(row)))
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
