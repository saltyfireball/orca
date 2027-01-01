// BAD-2358: what `orca backup restore` loads of the app, as one entry the desktop build keeps for the CLI
// (CLI_MAIN_ENTRY_NAMES). Only the CLI's own process loads it, with Orca stopped.
export { forkCallerProcessAgent } from '../pairing-person/caller-process-tree'
export { parseBackupKey } from './state-backup-file'
export { openStateBackup, type OpenedStateBackup } from './state-backup-restore'
