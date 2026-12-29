import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { exitedWithCode1 } from './git-optional-stdout'

/**
 * Global args that make Git merge every file as text; throws when the drivers cannot be read or overridden.
 * A configured driver such as `merge=ours` drops the branch's edit, so unmerged work looks landed.
 * Fork (BAD-2187): so does Git's built-in `union`, which no config lists. Git asks configured drivers
 * first, so naming one `union` replaces it wherever the attribute or `merge.default` comes from.
 */
export async function readTextMergeDriverArgs(runGit: GitBranchCleanupExec): Promise<string[]> {
  const { stdout } = await runGit([
    'config',
    '--null',
    '--name-only',
    '--get-regexp',
    // Filtered below: `.` in a longer pattern does not match a non-UTF-8 byte in a driver name.
    String.raw`^merge\.`
  ]).catch((error: unknown) => {
    // Only exit 1 means no driver is configured.
    if (exitedWithCode1(error)) {
      return { stdout: '' }
    }
    throw error
  })
  const keys = [
    ...new Set([
      'merge.union.driver',
      ...stdout.split('\0').filter((key) => key.endsWith('.driver'))
    ])
  ]
  // `-c` ends the key at its first `=`, and a non-UTF-8 name decodes to a different key.
  if (keys.some((key) => /[=\uFFFD]/.test(key))) {
    throw new Error('A configured merge driver cannot be overridden')
  }
  return keys.flatMap((key) => ['-c', `${key}=git merge-file -q %A %O %B`])
}
