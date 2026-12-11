// BAD-1752 (FORK.md "A folder the desktop and orcad share"): the desktop app and orcad never run at
// once on one data folder (one instance lock, removed on release), so a desktop start that saw no
// orcad marker dropped the copy of the rows key orcad needs. An installed `orca serve` unit for the
// folder also says orcad serves it. A run that cannot read the key logs the rows it holds, why,
// and how to recover. Keep electron out of this file: orcad loads it.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { serveServiceUnitsFor } from '../../../cli/runtime/serve/supervision/serve-service-unit'
import type { RowsRecordKey } from './rows-record-key'

/** How a person gets the rows back when the key cannot be read in this run. */
const ROWS_KEY_RECOVERY =
  'To recover, stop the server and start the desktop app on this host once (it gives the server ' +
  'a copy of the key), then start the server again; or approve each device.'

/** A held device's reason when this run could not read the key (`problem`), else null. */
export function heldWithoutKeyReason(problem: string | null): string | null {
  return problem
    ? `This server could not read the key of its device rows records (${problem}), so every ` +
        `paired device waits for approval. ${ROWS_KEY_RECOVERY}`
    : null
}

let serveHomeForTests: string | null = null

/** `orca serve service install` put a unit on this host that serves `dir`. */
export function serveUnitServes(dir: string): boolean {
  const home = serveHomeForTests ?? homedir()
  return serveServiceUnitsFor(process.platform, home, dir).some(({ unitPath, names }) => {
    try {
      // Why the newline: a unit for a folder inside this one must not match by prefix.
      return readFileSync(unitPath, 'utf8').includes(`${names}\n`)
    } catch {
      return false
    }
  })
}

/** Rows held only because this run has no key are logged with why and how to recover. */
export function logRowsHeldWithoutKey(
  { key, problem }: RowsRecordKey,
  file: string,
  names: readonly string[]
): void {
  if (key || names.length === 0) {
    return
  }
  console.error(
    `[device-rows] Holding every row of ${file} for approval (${names.join(', ')}): the key of ` +
      `the device rows records could not be read: ${problem ?? 'unknown'}. ${ROWS_KEY_RECOVERY}`
  )
}

/** Tests: look for serve units under `home` (null: the real home). */
export function setServeUnitHomeForTests(home: string | null): void {
  serveHomeForTests = home
}
