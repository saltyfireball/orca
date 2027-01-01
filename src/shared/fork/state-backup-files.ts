/** BAD-2358: holds the backup's folder, this install's id and the sealed key; apart so the command guards,
 *  which keep agents out of it, load nothing else. */
export const STATE_BACKUP_FILE = 'fork-state-backup.json'
