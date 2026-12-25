// A small list the fork keeps in one JSON file in the app's data folder (BAD-2114, BAD-2118): read
// once on first use, bounded by age and count, changed in memory at once and written through one
// ordered queue by temp file and rename, mode 0600, so it survives a restart.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { unknownField } from '../../../shared/fork/unknown-field'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

type Opened<T> = { path: string | null; records: T[] }

export class KeptRecords<T extends { at: number }> {
  private active: { path: string | null; opened: Promise<Opened<T>> } | null = null
  private saving: Promise<void> = Promise.resolve()

  constructor(
    private readonly options: {
      fileName: string
      keepMs: number
      max: number
      valid: (value: unknown) => value is T
    }
  ) {}

  /** The records still within the age limit, oldest first. */
  async list(now: number = Date.now()): Promise<T[]> {
    return this.prune((await this.open()).records, now)
  }

  /** Applies `change` to the kept records with no gap a reader could see, then saves them. */
  async update(change: (records: T[]) => T[], now: number = Date.now()): Promise<void> {
    const opened = await this.open()
    opened.records = this.prune(change(this.prune(opened.records, now)), now)
    const { path } = opened
    if (!path) {
      return
    }
    const text = JSON.stringify({ version: 1, records: opened.records })
    this.saving = this.saving.then(async () => {
      const temp = `${path}.${randomUUID()}.tmp`
      try {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(temp, text, { mode: 0o600 })
        await rename(temp, path)
      } catch (error) {
        await rm(temp, { force: true }).catch(() => {})
        console.warn(`[fork] could not save ${this.options.fileName}:`, error)
      }
    })
    await this.saving
  }

  /** Tests: the next read comes from the file, as after a restart. */
  reopenForTests(): void {
    this.active = null
  }

  private prune(records: readonly T[], now: number): T[] {
    return records
      .filter((record) => now - record.at < this.options.keepMs)
      .slice(-this.options.max)
  }

  /** Reopened when the app's data folder changes (tests). */
  private open(): Promise<Opened<T>> {
    const path = hasAppEnvironment()
      ? join(getAppEnvironment().getPath('userData'), this.options.fileName)
      : null
    if (!this.active || this.active.path !== path) {
      this.active = { path, opened: this.load(path).then((records) => ({ path, records })) }
    }
    return this.active.opened
  }

  private async load(path: string | null): Promise<T[]> {
    if (!path) {
      return []
    }
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
      const records =
        parsed && typeof parsed === 'object' && 'records' in parsed ? parsed.records : undefined
      return Array.isArray(records) ? records.filter(this.options.valid) : []
    } catch (error) {
      if (unknownField(error, 'code') !== 'ENOENT') {
        console.warn(`[fork] could not read ${this.options.fileName}:`, error)
      }
      return []
    }
  }
}
