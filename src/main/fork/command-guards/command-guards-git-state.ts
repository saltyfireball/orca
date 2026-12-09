// Command guards (FORK.md, BAD-686): the checked-out and default branch of a directory, read from
// the .git files (HEAD and refs/remotes/origin/HEAD) so the guard never runs git. Keep electron
// out of this file.
// BAD-1647: read with fs/promises. The guard's rules stay synchronous: `evaluateWithGitState` runs
// them once to learn which folders they ask about, reads those, and runs them again on the answers,
// so the verdict is decided, as before, before the command runs.
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { CommandGuardGit } from '../../../shared/fork/command-guards-rules'

const NONE: CommandGuardGit = { current: null, defaultBranch: null }
const MAX_LEVELS = 40

async function readText(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch {
    return null
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** The `.git` entry at or above `dir`: a folder, or the file a linked worktree has. */
async function findDotGit(dir: string): Promise<string | null> {
  let at = resolve(dir)
  for (let level = 0; level < MAX_LEVELS; level += 1) {
    const candidate = join(at, '.git')
    if (await exists(candidate)) {
      return candidate
    }
    const parent = dirname(at)
    if (parent === at) {
      return null
    }
    at = parent
  }
  return null
}

/** This worktree's git folder and the one that holds the shared refs. */
async function gitDirs(dotGit: string): Promise<{ gitDir: string; commonDir: string } | null> {
  try {
    if ((await stat(dotGit)).isDirectory()) {
      return { gitDir: dotGit, commonDir: dotGit }
    }
  } catch {
    return null
  }
  const pointer = (await readText(dotGit))?.match(/^gitdir:\s*(.+)$/)?.[1]
  if (!pointer) {
    return null
  }
  const gitDir = isAbsolute(pointer) ? pointer : resolve(dirname(dotGit), pointer)
  const common = await readText(join(gitDir, 'commondir'))
  return { gitDir, commonDir: common ? resolve(gitDir, common) : gitDir }
}

export async function readCommandGuardGit(dir: string): Promise<CommandGuardGit> {
  const dotGit = await findDotGit(dir)
  const dirs = dotGit ? await gitDirs(dotGit) : null
  if (!dirs) {
    return NONE
  }
  const current = (await readText(join(dirs.gitDir, 'HEAD')))?.match(
    /^ref:\s*refs\/heads\/(.+)$/
  )?.[1]
  const remoteHead = (
    await readText(join(dirs.commonDir, 'refs', 'remotes', 'origin', 'HEAD'))
  )?.match(/^ref:\s*refs\/remotes\/origin\/(.+)$/)?.[1]
  return { current: current ?? null, defaultBranch: remoteHead ?? null }
}

/** Which folders the rules read is set by the command, not by what the reads find, so the second
 *  pass asks only about folders the first read. A folder still unread after that is an error,
 *  never a guess. */
export async function evaluateWithGitState<T>(
  evaluate: (gitState: (dir: string) => CommandGuardGit) => T
): Promise<T> {
  const states = new Map<string, CommandGuardGit>()
  for (let pass = 0; pass < 3; pass += 1) {
    const missing = new Set<string>()
    const result = evaluate((dir) => {
      const known = states.get(dir)
      if (!known) {
        missing.add(dir)
      }
      return known ?? NONE
    })
    if (missing.size === 0) {
      return result
    }
    await Promise.all(
      [...missing].map(async (dir) => states.set(dir, await readCommandGuardGit(dir)))
    )
  }
  throw new Error('the command guard asked about a folder it had not named')
}
