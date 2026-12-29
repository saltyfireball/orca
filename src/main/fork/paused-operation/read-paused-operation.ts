// BAD-2144 (FORK.md "A delete stops at a paused rebase"): reads the marker files the status read's
// `conflictOperation` comes from, plus a bisect, a git am and an autostash. Read fresh each time:
// pausing an operation can leave the index alone, so a cached status may predate it.
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { PausedOperation } from '../../../shared/fork/paused-operation'
import { readOperationInGitDir } from '../../git/source-control/mutations/git-conflict-operation'
import { resolveGitDir } from '../../git/source-control/resolve-git-dir'
import { readAutostashCommitIds } from '../../git/worktrees/removal/autostashed-edits'

async function isPresent(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

/** Null when nothing is paused or `path` is no checkout. Throws when a marker cannot be read. */
export async function readPausedOperation(
  path: string,
  options: { wslDistro?: string; signal?: AbortSignal } = {}
): Promise<PausedOperation | null> {
  const gitDir = await resolveGitDir(path, options)
  if (!(await isPresent(join(gitDir, 'HEAD')))) {
    return null
  }
  const [marked, bisecting, stashes] = await Promise.all([
    readOperationInGitDir(gitDir, 'throw'),
    isPresent(join(gitDir, 'BISECT_LOG')),
    readAutostashCommitIds(path, options)
  ])
  const operation = marked === 'git am' ? 'am' : (marked ?? (bisecting ? 'bisect' : null))
  const autostash = stashes.length > 0
  return operation || autostash ? { operation, autostash } : null
}
