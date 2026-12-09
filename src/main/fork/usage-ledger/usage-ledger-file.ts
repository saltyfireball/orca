// SLRM-2103 (FORK.md "Usage ledger and cache-cold cue"): the ledger's file in the app's data
// folder. Writes are batched (one write per quiet spell) and flushed on quit; an unreadable file
// starts an empty ledger rather than failing start-up. BAD-1652: the batched saves are written
// off the main thread; only the quit flush is synchronous.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { writeForkSecureFile } from '../secure-write/fork-secure-write'
import { emptyLedgerData, parseLedgerData, type UsageLedgerData } from './usage-ledger-model'

export const USAGE_LEDGER_FILE_NAME = 'fork-usage-ledger.json'
export const USAGE_LEDGER_WRITE_DELAY_MS = 10_000

/**
 * Start-up only (once, at install): reads the saved ledger and makes sure its folder exists, so
 * the batched saves after it need no folder work.
 */
export function readLedgerFile(path: string): UsageLedgerData {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  } catch (error) {
    console.warn('[fork-usage-ledger] Could not create the usage ledger folder:', error)
  }
  if (!existsSync(path)) {
    return emptyLedgerData()
  }
  try {
    return parseLedgerData(readFileSync(path, 'utf8'))
  } catch (error) {
    console.warn('[fork-usage-ledger] Could not read the usage ledger; starting empty:', error)
    return emptyLedgerData()
  }
}

/** Quit only: the last save must land before the process exits. */
function writeLedgerFileAtQuit(path: string, data: UsageLedgerData): void {
  writeFileAtomically(path, JSON.stringify(data), { mode: 0o600 })
}

/**
 * Coalesces saves: `schedule` after each change (one async save per quiet spell), `saveNow` for
 * a save that answers once it is on disk, `flush` on quit. Saves run one at a time, each writing
 * the ledger as it is when it starts.
 */
export class LedgerFileWriter {
  private timer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> = Promise.resolve()
  private inFlight = 0
  private quit = false

  constructor(
    private readonly path: string,
    private readonly snapshot: () => UsageLedgerData,
    private readonly delayMs = USAGE_LEDGER_WRITE_DELAY_MS
  ) {}

  schedule(): void {
    if (this.timer || this.quit) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.saveNow().catch((error: unknown) => {
        console.warn('[fork-usage-ledger] Could not save the usage ledger:', error)
      })
    }, this.delayMs)
    this.timer.unref?.()
  }

  /** Saves the ledger off the main thread; rejects when the write fails. */
  saveNow(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.inFlight += 1
    const save = async (): Promise<void> => {
      try {
        if (this.quit) {
          return
        }
        // A save still on its way when the quit flush writes must not land after it.
        await writeForkSecureFile(this.path, JSON.stringify(this.snapshot()), {
          stillWanted: () => !this.quit,
          privateFolder: false
        })
      } finally {
        this.inFlight -= 1
      }
    }
    const run = this.saving.then(save, save)
    this.saving = run.catch(() => undefined)
    return run
  }

  /** Quit: anything not saved yet (waiting or on its way) is written now, synchronously. */
  flush(): void {
    if (!this.timer && this.inFlight === 0) {
      return
    }
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.quit = true
    try {
      writeLedgerFileAtQuit(this.path, this.snapshot())
    } catch (error) {
      console.warn('[fork-usage-ledger] Could not save the usage ledger:', error)
    }
  }
}
