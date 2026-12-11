// BAD-1728 (FORK.md "Server updates"): a server is never moved back to a build that cannot read its
// paired device records. 1.4.304001 and older open only a key sealed in their own runtime (BAD-1713)
// and older ones rewrite the record unkeyed (BAD-1676), so every paired device would wait for a
// person, which a headless server may have no window for. Checked before the job starts.
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { compareForkVersions } from '../../../shared/fork/server-update'
import { DEVICE_ROWS_RECORD_FILE } from '../../../shared/fork/pairing-files'

/** The first release that reads every record this build writes. */
export const FORK_ROWS_RECORD_FLOOR = '1.4.304002'

/** Why going to `target` is refused on this data folder; null when it may go. */
export async function forkRowsRecordRollbackRefusal(
  userDataPath: string,
  target: string
): Promise<string | null> {
  const order = compareForkVersions(target, FORK_ROWS_RECORD_FLOOR)
  if (order === null || order >= 0) {
    return null
  }
  const recorded = await access(join(userDataPath, DEVICE_ROWS_RECORD_FILE)).then(
    () => true,
    () => false
  )
  if (!recorded) {
    return null
  }
  return (
    `refusing to go back to ${target}: releases before ${FORK_ROWS_RECORD_FLOOR} cannot read this ` +
    "server's record of paired devices, so every paired phone and desktop would wait for a person"
  )
}

/** Throws the refusal, after `refused` (the job's admission is let go). */
export async function forkAssertRowsRecordTarget(
  userDataPath: string,
  target: string,
  refused: () => void = () => {}
): Promise<void> {
  const refusal = await forkRowsRecordRollbackRefusal(userDataPath, target)
  if (refusal) {
    refused()
    throw new Error(refusal)
  }
}
