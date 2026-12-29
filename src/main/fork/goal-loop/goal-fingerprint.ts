import { createHash } from 'node:crypto'
import { localCheckRunner } from '../completion-contract/check-runner'

// Shell text, so it takes by hand what the git runner adds to a read (BAD-1477, BAD-2212): no program
// core.fsmonitor names, and no write or lock of the index.
const STATUS = 'git --no-optional-locks -c core.fsmonitor=false status --porcelain=v1 -uall'
const DIFF = 'git -c core.fsmonitor=false -c diff.autoRefreshIndex=false diff HEAD'
const FINGERPRINT_COMMAND = `${STATUS} 2>/dev/null; ${DIFF} 2>/dev/null; git rev-parse HEAD 2>/dev/null || ls -lAR 2>/dev/null`

/** What the agent changed: its uncommitted work, its head commit, else a folder listing. */
export async function workspaceFingerprint(cwd: string): Promise<string> {
  const raw = await localCheckRunner({ cwd, connectionId: null }, FINGERPRINT_COMMAND, 30_000)
  return createHash('sha1').update(raw.output).digest('hex').slice(0, 12)
}
