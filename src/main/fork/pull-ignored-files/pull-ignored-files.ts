// BAD-2189 (FORK.md): git treats an ignored file as one it may replace, so a pull, merge or rebase
// that starts to track .env drops the local copy with exit 0. `git pull` takes no
// --no-overwrite-ignore, and a true merge or a rebase replaces the file even with it, so Orca looks
// after the fetch and stops, naming the files. It never moves or deletes one.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { PERSON_ASK_HIDDEN_CHARACTERS } from '#shared/fork/pairing-person-ask-text'
import type { GitCommitAction } from '#shared/git/commands/git-commit-action'
import type { EffectiveGitUpstream } from '#shared/git/remotes/git-effective-upstream'
import type { GitPushTarget } from '#shared/worktree/types'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

type GitOptions = GitRuntimeOptions & { cwd: string }

const MAX_BUFFER = 64 * 1024 * 1024
const LOOKS_AT_ONCE = 32
const NAMED = 5
const NAME_LENGTH = 80
const DIFF_NAMES = ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-relative']

/** Already worded for the person: the callers' git error wording would drop the file names. */
export class IgnoredFilesInTheWayError extends Error {}

function hasExitCode(error: unknown, code: number): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function list(args: string[], options: GitOptions, stdin?: string): Promise<string[]> {
  const { stdout } = await gitExecFileAsync(args, {
    ...options,
    maxBuffer: MAX_BUFFER,
    ...(stdin === undefined ? {} : { stdin })
  })
  return stdout.split('\0').filter(Boolean)
}

async function commitOf(ref: string, options: GitOptions): Promise<string | null> {
  const args = ['rev-parse', '-q', '--verify', '--end-of-options', `${ref}^{commit}`]
  try {
    return (await gitExecFileAsync(args, options)).stdout.trim() || null
  } catch (error) {
    if (hasExitCode(error, 1)) {
      return null
    }
    throw error
  }
}

/** Paths the incoming side writes that HEAD does not track. */
async function writtenPaths(
  incoming: string,
  replays: () => Promise<boolean>,
  options: GitOptions
): Promise<string[]> {
  if (!(await commitOf('HEAD', options))) {
    return list(['ls-tree', '-r', '-z', '--name-only', '--full-tree', incoming], options)
  }
  const missing = await list([...DIFF_NAMES, '--diff-filter=A', 'HEAD', incoming, '--'], options)
  // A rebase checks out the whole incoming side first; a merge writes only what changed there.
  if (missing.length === 0 || (await replays())) {
    return missing
  }
  const base = await gitExecFileAsync(['merge-base', 'HEAD', incoming], options).then(
    ({ stdout }) => stdout.trim(),
    (error: unknown) => {
      if (hasExitCode(error, 1)) {
        return ''
      }
      throw error
    }
  )
  if (!base) {
    return missing
  }
  const changed = new Set(await list([...DIFF_NAMES, base, incoming, '--'], options))
  return missing.filter((path) => changed.has(path))
}

type OnDisk = 'folder' | 'file' | 'nothing'

/** What already lies where each path goes: the path itself, or a file where its folder must be. */
async function inTheWay(
  worktreePath: string,
  paths: readonly string[]
): Promise<{ files: string[]; folders: string[] }> {
  const looked = new Map<string, Promise<OnDisk>>()
  const look = (path: string): Promise<OnDisk> => {
    const known =
      looked.get(path) ??
      lstat(join(worktreePath, path)).then(
        (entry): OnDisk => (entry.isDirectory() ? 'folder' : 'file'),
        (error: NodeJS.ErrnoException): OnDisk => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
            return 'nothing'
          }
          throw error
        }
      )
    looked.set(path, known)
    return known
  }
  const files = new Set<string>()
  const folders = new Set<string>()
  const place = async (path: string): Promise<void> => {
    const parts = path.split('/')
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const part = parts.slice(0, depth).join('/')
      const found = await look(part)
      if (found === 'nothing') {
        return
      }
      if (found === 'file') {
        files.add(part)
        return
      }
    }
    folders.add(path)
  }
  for (let start = 0; start < paths.length; start += LOOKS_AT_ONCE) {
    await Promise.all(paths.slice(start, start + LOOKS_AT_ONCE).map(place))
  }
  return { files: [...files], folders: [...folders] }
}

async function ignoredAmong(files: string[], options: GitOptions): Promise<string[]> {
  if (files.length === 0) {
    return []
  }
  try {
    // Leaves tracked paths out. git itself refuses to replace the untracked ones it does not list.
    return await list(['check-ignore', '-z', '--stdin'], options, `${files.join('\0')}\0`)
  } catch (error) {
    if (hasExitCode(error, 1)) {
      return []
    }
    throw error
  }
}

function named(paths: string[]): string {
  const shown = paths.slice(0, NAMED).map((path) => {
    const plain = path.replace(PERSON_ASK_HIDDEN_CHARACTERS, '?')
    return plain.length > NAME_LENGTH ? `...${plain.slice(-NAME_LENGTH)}` : plain
  })
  const more = paths.length - shown.length
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** Throws, naming each ignored file that lies where one of `paths` goes. */
async function refuseIgnoredInTheWay(
  worktreePath: string,
  paths: readonly string[],
  options: GitOptions,
  by: 'pull' | 'rebase' | GitCommitAction
): Promise<void> {
  const { files, folders } = await inTheWay(worktreePath, paths)
  const lost = await ignoredAmong(files, options)
  for (const folder of folders) {
    const args = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--']
    lost.push(...(await list([...args, `:(top,literal)${folder}`], options)))
  }
  if (lost.length > 0) {
    const what = lost.length === 1 ? 'This ignored file' : 'These ignored files'
    throw new IgnoredFilesInTheWayError(
      `${what} would be overwritten by the ${by}: ${named(lost.toSorted())}. Move or rename ${lost.length === 1 ? 'it' : 'them'}, then try again. The branch was not moved.`
    )
  }
}

/** Hook after the fetch and before the merge or rebase: throws, naming each ignored file that would go. */
export async function forkKeepIgnoredFiles(
  worktreePath: string,
  incomingRef: string,
  options: GitOptions,
  { by, replays }: { by: 'pull' | 'rebase'; replays: () => Promise<boolean> }
): Promise<void> {
  const incoming = await commitOf(incomingRef, options)
  // Nothing was fetched under that name: git's own command says so.
  if (!incoming) {
    return
  }
  await refuseIgnoredInTheWay(
    worktreePath,
    await writtenPaths(incoming, replays, options),
    options,
    by
  )
}

/** Before a cherry-pick or revert (BAD-2200), whose commit changes are the only paths it writes. */
export async function forkKeepIgnoredFilesOnCommitAction(
  worktreePath: string,
  operation: GitCommitAction,
  commitId: string,
  parentId: string | undefined,
  options: GitOptions
): Promise<void> {
  const [from, to] = operation === 'revert' ? [commitId, parentId] : [parentId, commitId]
  // Reverting a root commit only takes files away.
  if (!to) {
    return
  }
  const after = ['ls-tree', '-r', '-z', '--name-only', '--full-tree', to]
  const written = await list(
    from ? [...DIFF_NAMES, '--diff-filter=d', from, to, '--'] : after,
    options
  )
  if (written.length === 0) {
    return
  }
  const missing = new Set(
    await list(
      (await commitOf('HEAD', options))
        ? [...DIFF_NAMES, '--diff-filter=A', 'HEAD', to, '--']
        : after,
      options
    )
  )
  await refuseIgnoredInTheWay(
    worktreePath,
    written.filter((path) => missing.has(path)),
    options,
    operation
  )
}

/** The same for `git pull`: the branch it names, else the configured upstream; neither is git's to report. */
export async function forkKeepIgnoredFilesOnPull(
  worktreePath: string,
  target: Pick<GitPushTarget, 'remoteName' | 'branchName'> | null,
  upstream: EffectiveGitUpstream | null,
  options: GitOptions,
  replays: () => Promise<boolean>
): Promise<void> {
  const incoming = target
    ? `refs/remotes/${target.remoteName}/${target.branchName}`
    : upstream?.isConfiguredUpstream
      ? upstream.upstreamRef
      : null
  if (incoming) {
    await forkKeepIgnoredFiles(worktreePath, incoming, options, { by: 'pull', replays })
  }
}
