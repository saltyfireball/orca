// BAD-2358 (FORK.md "Backup of Orca's own state"): `orca backup`.
import type { CommandHandler } from '../dispatch/dispatch'

export const FORK_BACKUP_HANDLERS: Record<string, CommandHandler> = {
  // Loaded only for a restore: it brings the databases with it.
  'backup restore': async (context) =>
    (await import('./backup-restore.js')).backupRestoreHandler(context)
}
