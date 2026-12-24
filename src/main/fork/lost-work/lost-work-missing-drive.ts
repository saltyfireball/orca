// BAD-2101: a worktree on an unplugged or unmounted drive looks like a deleted one. Says which drive a
// missing path would be on, and never calls it unmounted unless the mount table and the folder agree.
import { lstat, readdir } from 'node:fs/promises'
import { userInfo } from 'node:os'
import type { LostWorkMissingDrive } from '../../../shared/fork/lost-work'
import { FORK_HOST_MOUNT_IO, type ForkMountIo } from '../worktree-mount-stop/worktree-mount-stop'

export type MissingDriveIo = Pick<ForkMountIo, 'platform' | 'hostMounts'>

const MOUNT_ROOTS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['/Volumes'],
  linux: ['/run/media', '/media', '/mnt']
}

function userName(): string | null {
  try {
    return userInfo().username
  } catch {
    // A container user with no passwd entry.
    return null
  }
}

/** Where the path's drive would be mounted; udisks puts a folder per user above the drive's own. */
function mountFolder(root: string, path: string): string | null {
  const names = path.slice(root.length + 1).split('/')
  const perUser = root === '/run/media' || (root === '/media' && names[0] === userName())
  const depth = perUser ? 2 : 1
  return names.length >= depth && names[0] ? [root, ...names.slice(0, depth)].join('/') : null
}

const isGone = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT'

/** Null when the path is under no mount folder, or its drive is there. */
export async function missingPathDrive(
  path: string,
  io: MissingDriveIo = FORK_HOST_MOUNT_IO
): Promise<LostWorkMissingDrive | null> {
  const root = MOUNT_ROOTS[io.platform]?.find((candidate) => path.startsWith(`${candidate}/`))
  const folder = root ? mountFolder(root, path) : null
  if (!root || !folder) {
    return null
  }
  const fold = (value: string) => (io.platform === 'darwin' ? value.toLowerCase() : value)
  const covers = (point: string) =>
    fold(`${point}/`).startsWith(fold(`${root}/`)) && fold(path).startsWith(fold(`${point}/`))
  try {
    if ((await io.hostMounts()).some(covers)) {
      return null
    }
    // macOS links the startup disk into /Volumes.
    if ((await lstat(folder)).isSymbolicLink()) {
      return null
    }
    // An empty folder is a mount point with nothing on it; one with files may be a plain folder.
    const empty = (await readdir(folder)).length === 0
    return { path: folder, state: empty ? 'not-mounted' : 'unknown' }
  } catch (error) {
    return { path: folder, state: isGone(error) ? 'not-mounted' : 'unknown' }
  }
}
