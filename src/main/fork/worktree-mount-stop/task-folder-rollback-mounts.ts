// BAD-2104: the rollbacks of a multi-repo create that delete the whole task folder keep whatever holds
// a mounted disk, and the create's error says so.
import { rm } from '../../filesystem/asar-transparent-fs'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { ForkMountRefusal, forkRefuseMountsBelow } from './worktree-mount-stop'

export type ForkTaskFolderMountStop = {
  /** True when this git checkout must stay: a mount is inside, or the table could not be read. */
  keeps: (checkoutPath: string, sourcePath: string) => Promise<boolean>
  /** Best-effort recursive delete, unless something below the task folder must stay. */
  deleteRoot: (taskRootPath: string) => Promise<void>
  /** The create's own error, with what was kept and why when anything was. */
  explain: (error: unknown) => unknown
}

export function forkTaskFolderMountStop(): ForkTaskFolderMountStop {
  let refusal: ForkMountRefusal | null = null
  const refused = async (path: string, distro?: string): Promise<boolean> => {
    try {
      await forkRefuseMountsBelow(path, undefined, distro)
      return false
    } catch (error) {
      refusal ??=
        error instanceof ForkMountRefusal
          ? error
          : new ForkMountRefusal(`Refusing to delete ${path}: ${String(error)}`)
      return true
    }
  }
  return {
    keeps: (checkoutPath, sourcePath) => refused(checkoutPath, parseWslUncPath(sourcePath)?.distro),
    deleteRoot: async (taskRootPath) => {
      // Checked even after a clean pass: a checkout whose add failed is in no rollback list.
      if (!refusal && !(await refused(taskRootPath))) {
        await rm(taskRootPath, { recursive: true, force: true }).catch(() => undefined)
      }
    },
    explain: (error) =>
      refusal
        ? new Error(
            `${error instanceof Error ? error.message : String(error)}\nThe new workspace's folder was not cleaned up. ${refusal.message}`,
            { cause: error }
          )
        : error
  }
}
