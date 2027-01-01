// BAD-2358: what the main thread asks the backup's worker thread, and what it answers.
import type { StateBackupJob, StateBackupResult } from './state-backup-write'

/** Structured clone hands the key over as plain bytes. */
export type StateBackupWorkerRequest = Omit<
  StateBackupJob,
  'key' | 'profileId' | 'profileDatabase'
> & { key: Uint8Array }

export type StateBackupWorkerReply =
  | { ok: true; result: StateBackupResult }
  | { ok: false; error: string }
