import { lstat, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { RefusedDiscard } from '#shared/source-control/listing/source-control-discard-all-sequence'
import { forkFindNestedRepoDiscardRefusals } from '../../../fork/nested-repo-work/nested-repo-discard'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { ancestorDirectories } from '../../repositories/discovery/repo-git-marker-scan'
import { listWorktreesStrict } from '../../worktrees/catalog/worktree-listing'
import { canonicalWorktreePath } from '../../worktrees/catalog/worktree-path-comparison'
import { gitReportedPath } from '../git-pathspec'
import { ignoreAbsence, worktreeHostPaths } from './tracked-restore-guard'

const GUARD_CONCURRENCY = 16

/**
 * Selected folders that are or contain a worktree of this repository. The doubled -f that lets Git
 * clean nested repositories would also delete those worktrees.
 */
export async function findNestedWorktreeRefusals(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<RefusedDiscard[]> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  // Fork (BAD-2273): in the order asked for, so refusals never come in the order the disk answered.
  const found = await mapWithConcurrency(filePaths, GUARD_CONCURRENCY, async (filePath) => {
    const hostPath = toHostPath(gitReportedPath(filePath, worktreePath, options))
    // Discarding a symlink to a worktree removes only the link.
    return (await lstat(hostPath).catch(ignoreAbsence))?.isDirectory()
      ? [[filePath, canonicalWorktreePath(await realpath(hostPath))] as const]
      : []
  })
  const folders = new Map(found.flat())
  if (folders.size === 0) {
    return []
  }
  const listed = await listWorktreesStrict(worktreePath, {
    ...options,
    includeCreatePreparations: true
  })
  const selectedFolders = new Set(folders.values())
  const holders = await mapWithConcurrency(listed, GUARD_CONCURRENCY, async (worktree) => {
    const realPath = await realpath(worktree.path).catch(() => worktree.path)
    const holdingFolders = ancestorDirectories(canonicalWorktreePath(realPath)).filter((folder) =>
      selectedFolders.has(folder)
    )
    if (holdingFolders.length === 0) {
      return []
    }
    // Git keeps listing a worktree whose folder was deleted, or replaced by files or a clone.
    const marker = await lstat(path.join(realPath, '.git')).catch(ignoreAbsence)
    return marker && (worktree.isMainWorktree || !marker.isDirectory())
      ? holdingFolders.map((folder) => [folder, worktree.path] as const)
      : []
  })
  const worktreeByFolder = new Map(holders.flat())
  const refused: RefusedDiscard[] = []
  for (const [filePath, folder] of folders) {
    const heldWorktree = worktreeByFolder.get(folder)
    if (heldWorktree !== undefined) {
      refused.push({
        path: filePath,
        reason: `Cannot discard "${filePath}" because a Git worktree is checked out at "${heldWorktree}". Remove that worktree first.`
      })
    }
  }
  const held = new Set(refused.map(({ path: refusedPath }) => refusedPath))
  const rest = [...folders.keys()].filter((filePath) => !held.has(filePath))
  // Fork (BAD-2248): and folders with a separate repository whose work would be lost.
  return [...refused, ...(await forkFindNestedRepoDiscardRefusals(worktreePath, rest, options))]
}
