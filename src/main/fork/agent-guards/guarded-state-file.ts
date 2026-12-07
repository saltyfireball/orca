// Agent guards (BAD-1476, FORK.md "Spend caps for every agent"): a guards file kept with a latch.
// Every write puts the same text in a second file beside it (the latch first), and Orca checks both
// at start and on each sweep. A file that was there and is now missing, unreadable or different is
// never read as empty: the latch's copy is restored (a pause the changed file still holds is kept
// too), a notice is given and both files are written back. When neither copy can be read the
// caller is told (`unrecoverable`) and engages Pause all. Both files missing is a first start.
// Not a sandbox: a process of the same user that removes both while the app is down still gets
// through, as with Pause all's own files (BAD-1445).
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'

type Copy<T> = { kind: 'missing' } | { kind: 'unreadable' } | { kind: 'ok'; text: string; value: T }

export type GuardedStateNotice = { text: string; unrecoverable: boolean }

export type GuardedStateFileOptions<T> = {
  path: string
  latchPath: string
  /** Throws on text that is not this file. */
  parse: (text: string) => T
  empty: () => T
  /** The copy to keep when both read but differ; by default the latch's. */
  merge?: (latch: T, changed: T) => T
  notice: (notice: GuardedStateNotice) => void
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, text, { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export class GuardedStateFile<T> {
  private written: string | null = null
  private chain: Promise<void> = Promise.resolve()

  constructor(private readonly options: GuardedStateFileOptions<T>) {}

  private async read(path: string): Promise<Copy<T>> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
        ? { kind: 'missing' }
        : { kind: 'unreadable' }
    }
    try {
      return { kind: 'ok', text, value: this.options.parse(text) }
    } catch {
      return { kind: 'unreadable' }
    }
  }

  private name(): string {
    return basename(this.options.path)
  }

  /** The saved value, from whichever copy can be trusted. Call once, before the first write. */
  async load(serialize: (value: T) => string): Promise<T> {
    const main = await this.read(this.options.path)
    const latch = await this.read(this.options.latchPath)
    if (main.kind === 'missing' && latch.kind === 'missing') {
      return this.options.empty()
    }
    if (main.kind === 'ok' && latch.kind === 'missing') {
      // A build before the latch, or its first save: the file is taken as it is.
      await this.write(main.text).catch(() => undefined)
      return main.value
    }
    if (main.kind === 'ok' && latch.kind === 'ok' && main.text === latch.text) {
      this.written = main.text
      return main.value
    }
    let value: T
    let unrecoverable = false
    if (latch.kind === 'ok') {
      value =
        main.kind === 'ok' && this.options.merge
          ? this.options.merge(latch.value, main.value)
          : latch.value
    } else if (main.kind === 'ok') {
      value = main.value
    } else {
      unrecoverable = true
      value = this.options.empty()
      if (main.kind === 'unreadable') {
        await rename(this.options.path, `${this.options.path}.damaged-${Date.now()}`).catch(
          () => undefined
        )
      }
    }
    this.options.notice({
      text: unrecoverable
        ? `${this.name()} and its latch were damaged or removed outside Orca and neither copy could be read; Pause all was engaged until a person checks the agent guards.`
        : `${this.name()} was moved, deleted or changed outside Orca; the pauses and caps Orca last saved were restored.`,
      unrecoverable
    })
    await this.write(serialize(value)).catch((error: unknown) =>
      console.warn(`[fork-agent-guards] could not write back ${this.name()}`, error)
    )
    return value
  }

  /** Writes the latch, then the file. Writes run one at a time. */
  write(text: string): Promise<void> {
    const next = this.chain.then(async () => {
      await writeAtomic(this.options.latchPath, text)
      await writeAtomic(this.options.path, text)
      this.written = text
    })
    this.chain = next.catch(() => undefined)
    return next
  }

  /** While running: a file that no longer holds what Orca wrote is written back, with a notice. */
  async check(): Promise<void> {
    await this.chain
    const text = this.written
    if (text === null) {
      return
    }
    const [main, latch] = await Promise.all([
      readFile(this.options.path, 'utf8').catch(() => null),
      readFile(this.options.latchPath, 'utf8').catch(() => null)
    ])
    if (main === text && latch === text) {
      return
    }
    // A write that started meanwhile is newer: leave it be.
    if (this.written !== text) {
      return
    }
    this.options.notice({
      text: `${this.name()} was moved, deleted or changed outside Orca while it ran; the pauses and caps in force were written back.`,
      unrecoverable: false
    })
    await this.write(text)
  }
}
