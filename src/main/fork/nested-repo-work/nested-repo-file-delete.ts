// BAD-2307 (FORK.md "A folder delete from a phone or a paired computer stops at a repository with
// work in it"): files.delete has no Trash, so a clone inside the folder goes with its commits.
import { lstat } from 'node:fs/promises'
import { relative } from 'node:path'
import {
  nestedRepoDeleteMessage,
  nestedRepoDeleteUncheckedMessage
} from '#shared/fork/nested-repo-delete'
import { errorMessage } from '#shared/errors/error-message'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { NestedRepoWork } from '#shared/fork/nested-repo-removal'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { forkNestedRepoWaiver } from './nested-repo-waiver'
import { readNestedRepoWork } from './nested-repo-work'

// Phones and windows wait five minutes for a folder delete.
const CHECK_TIMEOUT_MS = 30_000

/** Refuses the delete of a folder over a repository whose work it would lose, or that cannot be read. */
export async function forkRefuseNestedRepoFileDelete(
  worktreePath: string,
  targetPath: string
): Promise<void> {
  if (forkNestedRepoWaiver().nested) {
    return
  }
  const path = relative(worktreePath, targetPath).replaceAll('\\', '/')
  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  let found: NestedRepoWork[]
  try {
    // A link is only unlinked.
    if (!(await lstat(targetPath)).isDirectory()) {
      return
    }
    found = await readNestedRepoWork(worktreePath, {
      wslDistro: parseWslPath(worktreePath)?.distro,
      signal: timeout,
      // A clone's own `.git` holds that clone's commits.
      within: path.replace(/\/\.git(\/.*)?$/i, ''),
      nameCommits: true
    })
  } catch (error) {
    // Nothing there: the delete itself answers.
    if (isDefinitiveAbsence(error)) {
      return
    }
    const reason = timeout.aborted
      ? `it took over ${CHECK_TIMEOUT_MS / 1000} seconds`
      : errorMessage(error)
    throw new Error(nestedRepoDeleteUncheckedMessage(path, reason), { cause: error })
  }
  if (found.length > 0) {
    throw new Error(nestedRepoDeleteMessage(found))
  }
}
