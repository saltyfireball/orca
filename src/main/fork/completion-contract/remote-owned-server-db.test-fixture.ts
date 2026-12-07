// The BAD-798 rig's server database (BAD-1530). In a file, `restartServer` opens it again the way
// the next start of Orca opens it, so a test can close Orca in the middle of something.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

export type ServerDbOptions = {
  /** The server's database is a file, which `restartServer` opens anew. */
  serverDbFile?: boolean
}

/** The server's database; in a file, `restartServer` opens it again and returns the old handle. */
export function serverDatabase(file: boolean, track: (dir: string) => void) {
  const path = file ? join(mkdtempSync(join(tmpdir(), 'remote-owned-db-')), 'orchestration.db') : ''
  if (file) {
    track(join(path, '..'))
  }
  let db = new OrchestrationDb(file ? path : ':memory:')
  return {
    get serverDb() {
      return db
    },
    restartServer: () => {
      if (!file) {
        throw new Error('restartServer needs serverDbFile')
      }
      const before = db
      db = new OrchestrationDb(path)
      return before
    }
  }
}
