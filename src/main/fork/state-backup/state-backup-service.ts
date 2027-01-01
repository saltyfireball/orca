// BAD-2358 (FORK.md "Backup of Orca's own state"): the daily backup, off until a person picks a folder.
// Keep electron out of this file: orcad loads it.
import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type {
  ForkStateBackupKeyResult,
  ForkStateBackupSetParams,
  ForkStateBackupSetResult,
  ForkStateBackupStatus
} from '#shared/fork/state-backup'
import { backupKeyText, newBackupKey } from './state-backup-file'
import { backupStagingFolder } from './state-backup-layout'
import type { StateBackupWorkerRequest } from './state-backup-request'
import {
  keyProtection,
  readStateBackupFile,
  sealKey,
  unsealKey,
  writeStateBackupFile,
  type SavedStateBackup
} from './state-backup-settings-file'
import { BackupFolderMissingError, listBackupFiles } from './state-backup-folder'
import type { StateBackupResult } from './state-backup-write'

const DAY_MS = 24 * 60 * 60_000
const LOOK_MS = 60 * 60_000
const FIRST_LOOK_MS = 5 * 60_000

type StateBackupHost = {
  userDataPath: string
  botsRoot: string
  appVersion: string
  run(request: StateBackupWorkerRequest): Promise<StateBackupResult>
  /** Called once when backups start to fail, not for each try. */
  tellFailed(error: string): void
}

export class StateBackupService {
  private saved: Promise<SavedStateBackup> | null = null
  private changing: Promise<unknown> = Promise.resolve()
  private running: Promise<void> | null = null

  constructor(private readonly host: StateBackupHost) {}

  start(): void {
    // What a crash left: plain copies of the databases, in the data folder.
    void rm(backupStagingFolder(this.host.userDataPath), { recursive: true, force: true }).catch(
      () => {}
    )
    const look = (): void => {
      void this.look().catch((error: unknown) =>
        console.warn('[state-backup] Could not look:', errorMessage(error))
      )
    }
    setTimeout(look, FIRST_LOOK_MS).unref?.()
    setInterval(look, LOOK_MS).unref?.()
  }

  async status(): Promise<ForkStateBackupStatus> {
    const { on, folder, keep, sealedKey, last, failure } = await this.read()
    const { refusal, warning } = keyProtection()
    return {
      on,
      folder,
      keep,
      hasKey: sealedKey !== null,
      running: this.running !== null,
      last,
      failure,
      cannotProtectKey: refusal,
      keyWarning: warning
    }
  }

  async set(params: ForkStateBackupSetParams): Promise<ForkStateBackupSetResult> {
    if (!params.on) {
      await this.change((saved) => ({ ...saved, on: false, failure: null }))
      return { status: await this.status() }
    }
    const folder = await this.checkedFolder(params.folder)
    const made: string[] = []
    await this.change(async (saved) => {
      // Read here too, so a key that is lost is said now and not at the first backup.
      let sealedKey = saved.sealedKey
      if (!sealedKey) {
        const key = newBackupKey()
        sealedKey = await sealKey(key)
        made.push(backupKeyText(key))
      }
      await unsealKey(sealedKey)
      return {
        ...saved,
        on: true,
        folder,
        keep: params.keep ?? saved.keep,
        sealedKey,
        last: null,
        failure: null
      }
    })
    this.begin()
    return { status: await this.status(), ...(made[0] ? { key: made[0] } : {}) }
  }

  async key(renew: boolean): Promise<ForkStateBackupKeyResult> {
    if (renew) {
      const key = newBackupKey()
      const earlier: string[] = []
      await this.change(async (saved) => {
        if (saved.sealedKey) {
          // One that cannot be read any more is why a person may ask for a new one.
          await unsealKey(saved.sealedKey).then(
            (old) => earlier.push(backupKeyText(old)),
            () => {}
          )
        }
        return { ...saved, sealedKey: await sealKey(key) }
      })
      return { key: backupKeyText(key), ...(earlier[0] ? { earlierKey: earlier[0] } : {}) }
    }
    const { sealedKey } = await this.read()
    if (!sealedKey) {
      throw new Error('There is no backup key yet. Switching the backup on makes one.')
    }
    return { key: backupKeyText(await unsealKey(sealedKey)) }
  }

  /** Starts one unless it runs already; `status` says how it goes. */
  async runNow(): Promise<ForkStateBackupStatus> {
    if (!(await this.read()).on) {
      throw new Error('The backup is off. Switch it on with a folder first.')
    }
    this.begin()
    return this.status()
  }

  /** Once an hour: a failed or missed day is tried again at the next look. */
  async look(now = Date.now()): Promise<void> {
    const { on, last } = await this.read()
    // A time still to come was written under a clock that ran ahead.
    if (on && (!last || now - last.at >= DAY_MS || last.at > now)) {
      await this.begin(now)
    }
  }

  private begin(now = Date.now()): Promise<void> {
    this.running ??= this.backUp(now)
      .catch((error: unknown) =>
        console.warn('[state-backup] Could not save how it went:', errorMessage(error))
      )
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  private async backUp(now: number): Promise<void> {
    const saved = await this.read()
    try {
      const { path, bytes } = await this.write(saved, now)
      await this.change((current) =>
        // The folder was changed while it ran: the new one has none yet.
        current.folder === saved.folder
          ? { ...current, last: { at: now, path, bytes }, failure: null }
          : current
      )
    } catch (error) {
      const text = errorMessage(error)
      console.warn('[state-backup] The backup failed:', text)
      let first = false
      await this.change((current) => {
        if (!current.on || current.folder !== saved.folder) {
          return current
        }
        first = current.failure === null
        return { ...current, failure: { at: now, error: text } }
      })
      if (first) {
        this.host.tellFailed(text)
      }
    }
  }

  private async write(saved: SavedStateBackup, now: number): Promise<StateBackupResult> {
    const { folder, sealedKey, installId, keep, last } = saved
    if (!folder || !sealedKey) {
      throw new Error('The backup has no folder or no key')
    }
    if (last && !(await hasOwnBackup(folder, installId))) {
      // The empty folder a disk is mounted on looks like a folder; writing there fills the wrong disk.
      throw new BackupFolderMissingError(folder)
    }
    const { userDataPath, botsRoot, appVersion } = this.host
    const key = await unsealKey(sealedKey)
    return this.host.run({
      userDataPath,
      botsRoot,
      appVersion,
      folder,
      keep,
      installId,
      key,
      now
    })
  }

  private async checkedFolder(folder: string): Promise<string> {
    if (!isAbsolute(folder)) {
      throw new Error('Give the full path of the folder.')
    }
    const path = resolve(folder)
    if (!(await stat(path).catch(() => null))?.isDirectory()) {
      throw new Error(`There is no folder at ${path}. Make it first, or connect its disk.`)
    }
    const inside = relative(this.host.userDataPath, path)
    if (!inside.startsWith('..') && !isAbsolute(inside)) {
      throw new Error("Pick a folder outside Orca's data folder, best on another disk.")
    }
    return path
  }

  private read(): Promise<SavedStateBackup> {
    this.saved ??= readStateBackupFile(this.host.userDataPath, randomUUID).catch(
      (error: unknown) => {
        this.saved = null
        throw error
      }
    )
    return this.saved
  }

  /** One change after another; it holds once the file is written. */
  private change(
    edit: (saved: SavedStateBackup) => SavedStateBackup | Promise<SavedStateBackup>
  ): Promise<void> {
    const step = this.changing.then(async () => {
      const before = await this.read()
      const after = await edit(before)
      if (after !== before) {
        await writeStateBackupFile(this.host.userDataPath, after)
        this.saved = Promise.resolve(after)
      }
    })
    this.changing = step.catch(() => {})
    return step
  }
}

async function hasOwnBackup(folder: string, installId: string): Promise<boolean> {
  const files = await listBackupFiles(folder).catch(() => [])
  return files.some((file) => file.installId === installId)
}
