// BAD-2358: the folder backups go to, and which files in it are this install's. Apart from the writer so the
// main thread does not load the databases.
import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readBackupHeader } from './state-backup-file'
import { BACKUP_FILE_SUFFIX } from './state-backup-layout'

export class BackupFolderMissingError extends Error {
  constructor(folder: string) {
    super(`The backup folder is missing: ${folder}. Is its disk connected?`)
  }
}

/** Keeps the newest `keep` files with `suffix` that this install wrote, as their headers say, besides the
 *  one just `written`, which a clock set back can make look old. Any other file stays, whatever its name. */
export async function removeOwnFiles(
  job: { folder: string; installId: string },
  suffix: string,
  keep: number,
  written?: string
): Promise<number> {
  const own = (await listBackupFiles(job.folder, suffix)).filter(
    ({ installId, path }) => installId === job.installId && path !== written
  )
  const old = own.sort((left, right) => right.createdAt - left.createdAt).slice(keep)
  await Promise.all(old.map(({ path }) => rm(path, { force: true })))
  return old.length
}

export async function listBackupFiles(
  folder: string,
  suffix = BACKUP_FILE_SUFFIX
): Promise<{ path: string; installId: string; createdAt: number }[]> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(suffix))
  const files = await Promise.all(
    names.map(async (name) => {
      const path = join(folder, name)
      try {
        if (!(await lstat(path)).isFile()) {
          return []
        }
        const { installId, createdAt } = await readBackupHeader(path)
        return [{ path, installId, createdAt }]
      } catch {
        // Not one of ours, or from a newer Orca: it stays.
        return []
      }
    })
  )
  return files.flat()
}
