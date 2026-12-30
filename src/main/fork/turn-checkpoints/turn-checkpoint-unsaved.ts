// BAD-2268 (FORK.md "Turn checkpoints"): files the checkpoint before a restore could not take. `git
// add --ignore-errors` passes over a file it cannot read and keeps the copy the store had before, or
// none, so writing over the file or deleting it would lose what is in it now.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { inTree, type CheckpointGit, type Shadow } from './turn-checkpoint-shadow'

/** Whether `path` runs through a linked folder, where what is on disk is another folder's file. */
async function behindLink(workTree: string, path: string): Promise<boolean> {
  const parts = path.split('/').slice(0, -1)
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const stats = await lstat(join(workTree, ...parts.slice(0, depth))).catch(() => null)
    if (stats?.isSymbolicLink()) {
      return true
    }
  }
  return false
}

/** Call it right after a checkpoint was taken, while the store's index is that checkpoint. */
export async function readUnsaved(
  git: CheckpointGit,
  shadow: Shadow
): Promise<{
  known: string[]
  /** For a path a restore would change; `inPre`: the checkpoint just taken has it. */
  isUnsaved: (path: string, inPre: boolean) => Promise<boolean>
}> {
  // What still differs from the index after `git add -A` could not be added.
  const out = await inTree(git, shadow, [
    'diff-files',
    '--name-only',
    '--diff-filter=MT',
    '--ignore-submodules=all',
    '-z'
  ])
  const known = out.split('\0').filter((path) => path.length > 0)
  const dirty = new Set(known)
  return {
    known,
    isUnsaved: async (path, inPre) => {
      if (dirty.has(path)) {
        return true
      }
      try {
        const stats = await lstat(join(shadow.workTree, path))
        return !inPre && !stats.isDirectory() && !(await behindLink(shadow.workTree, path))
      } catch (error) {
        return !isDefinitiveAbsence(error)
      }
    }
  }
}
