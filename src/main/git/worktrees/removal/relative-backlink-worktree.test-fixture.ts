import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { listWorktreesStrict } from '../catalog/worktree-listing'

const execFileAsync = promisify(execFile)

/**
 * A linked worktree whose admin `gitdir` is relative. Git before 2.48 neither writes nor lists such
 * a link, so there the worktree is listed first (`knownRemovedWorktree`) and the link written here.
 */
export async function addRelativeBacklinkWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string
): Promise<{ adminPath: string; backlink: string; knownRemovedWorktree?: GitWorktreeInfo }> {
  const git = (...args: string[]) => execFileAsync('git', args, { cwd: repoPath })
  await git('config', 'worktree.useRelativePaths', 'true')
  await git('worktree', 'add', '-q', worktreePath, '-b', branch)
  const link = (await readFile(join(worktreePath, '.git'), 'utf8')).trim().replace(/^gitdir: /, '')
  const adminPath = resolve(worktreePath, link)
  const backlinkFile = join(adminPath, 'gitdir')
  const backlink = (await readFile(backlinkFile, 'utf8')).trim()
  if (!isAbsolute(backlink)) {
    return { adminPath, backlink }
  }
  const listed = (await listWorktreesStrict(repoPath)).find((row) =>
    areWorktreePathsEqual(row.path, worktreePath)
  )
  if (!listed) {
    throw new Error(`Git did not list ${worktreePath}`)
  }
  await writeFile(backlinkFile, `${relative(adminPath, backlink)}\n`)
  return {
    adminPath,
    backlink: (await readFile(backlinkFile, 'utf8')).trim(),
    knownRemovedWorktree: listed
  }
}
