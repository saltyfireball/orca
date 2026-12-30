// BAD-2198 (FORK.md "Turn checkpoints"): Git for Windows walks through a junction as if it were a
// folder, so a chat's rewind could write old files into, or move files out of, whatever folder an
// agent linked there. A rewind leaves every path behind a linked folder alone and names the link.
// Elsewhere git replaces the link itself, and Linux git in WSL does too.
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import {
  checkpointWslDistro,
  type CheckpointGitTarget
} from '../../native-chat/checkpoints/git/git-checkpoint-env'

export type RewindLinks = {
  /** Full paths of the linked folders whose files were left out. */
  found: Set<string>
  /** Whether git writes through a linked folder; unset is native Windows. */
  gitFollowsLinks?: boolean
}

async function isLink(folder: string): Promise<boolean> {
  try {
    // Node reports a junction as a symbolic link too.
    return (await lstat(folder)).isSymbolicLink()
  } catch {
    return false
  }
}

/** Keeps the items whose path has no linked folder on the way down from `base`; notes the links. */
export async function forkLeaveOutBehindLinks<T>(
  target: CheckpointGitTarget,
  base: string,
  items: readonly T[],
  pathOf: (item: T) => string
): Promise<T[]> {
  const links = target.forkLinks
  const follows =
    links?.gitFollowsLinks ??
    (process.platform === 'win32' && !checkpointWslDistro(target.cwd, target.wslDistro))
  if (!follows) {
    return [...items]
  }
  const looked = new Map<string, Promise<boolean>>()
  const kept: T[] = []
  for (const item of items) {
    const parts = pathOf(item).replace(/\/+$/, '').split('/').slice(0, -1)
    let link: string | null = null
    for (let depth = 1; depth <= parts.length && link === null; depth += 1) {
      const folder = path.join(base, ...parts.slice(0, depth))
      const known = looked.get(folder) ?? isLink(folder)
      looked.set(folder, known)
      if (await known) {
        link = folder
      }
    }
    if (link === null) {
      kept.push(item)
    } else {
      links?.found.add(link)
    }
  }
  return kept
}

/** The links a rewind left out, as paths from the chat's folder; undefined when there are none. */
export async function forkLeftOutNames(
  cwd: string,
  links: RewindLinks
): Promise<string[] | undefined> {
  if (links.found.size === 0) {
    return undefined
  }
  const root = await realpath(cwd)
  const names = await Promise.all(
    [...links.found].map(async (link) => {
      const real = path.join(await realpath(path.dirname(link)), path.basename(link))
      return path.relative(root, real).split(path.sep).join('/')
    })
  )
  return [...new Set(names)].toSorted()
}
