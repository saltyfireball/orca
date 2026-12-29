// BAD-2101: a worktree on an unplugged or unmounted drive looks like a deleted one. Says which drive a
// missing path would be on, and never calls it unmounted unless the mount table and the folder agree.
// BAD-2137: Windows drive letters and shares, and on Linux the folders fstab mounts a disk at.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import type { LostWorkMissingDrive } from '../../../shared/fork/lost-work'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { FORK_HOST_MOUNT_IO, type ForkMountIo } from '../worktree-mount-stop/worktree-mount-stop'

export type MissingDriveIo = Pick<ForkMountIo, 'platform' | 'hostMounts'> & {
  /** The text of /etc/fstab; the host's own when left out. */
  fstab?: () => Promise<string>
}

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

/** A drive letter or a network share; a WSL path is its distro's, which cleanup asks about elsewhere. */
async function missingWindowsDrive(path: string): Promise<LostWorkMissingDrive | null> {
  const drive = /^(?:[A-Za-z]:|[\\/]{2}[^\\/]+[\\/][^\\/]+)(?=[\\/])/.exec(path)?.[0]
  if (!drive || parseWslUncPath(path)) {
    return null
  }
  try {
    await lstat(`${drive}\\`)
    return null
  } catch (error) {
    return { path: drive, state: isGone(error) ? 'not-mounted' : 'unknown' }
  }
}

async function readHostFstab(): Promise<string> {
  try {
    return await readFile('/etc/fstab', 'utf8')
  } catch (error) {
    if (isGone(error)) {
      return ''
    }
    throw error
  }
}

/** The deepest folder fstab mounts something at that holds the path. */
function fstabFolder(fstab: string, path: string): string | null {
  const folders = fstab.split('\n').flatMap((line) => {
    const [device, point] = line.trim().split(/\s+/)
    if (!device || device.startsWith('#') || !point?.startsWith('/')) {
      return []
    }
    const folder = point
      .replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(Number.parseInt(octal, 8)))
      .replace(/\/+$/, '')
    return folder && path.startsWith(`${folder}/`) ? [folder] : []
  })
  return folders.sort((left, right) => right.length - left.length)[0] ?? null
}

/** Whether a drive is at `folder`, once no mount covers the missing path there. */
async function unmountedFolder(folder: string): Promise<LostWorkMissingDrive | null> {
  try {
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

/** A disk mounted by hand at a folder such as /data leaves nothing behind that says so: when the whole
 *  top folder is gone or empty, nobody can tell a deleted workspace from an unplugged one. */
async function emptyTopFolder(
  path: string,
  io: MissingDriveIo
): Promise<LostWorkMissingDrive | null> {
  const folder = /^\/[^/]+(?=\/)/.exec(path)?.[0]
  const drive = folder ? await unmountedFolder(folder) : null
  if (!drive || drive.state !== 'not-mounted') {
    return null
  }
  const mounted = await io.hostMounts().then(
    (points) => points.some((point) => path.startsWith(`${point}/`)),
    () => false
  )
  return mounted ? null : { path: drive.path, state: 'unknown' }
}

/** Null when the path is under no mount folder, or its drive is there. */
export async function missingPathDrive(
  path: string,
  io: MissingDriveIo = FORK_HOST_MOUNT_IO
): Promise<LostWorkMissingDrive | null> {
  if (io.platform === 'win32') {
    return missingWindowsDrive(path)
  }
  const root = MOUNT_ROOTS[io.platform]?.find((candidate) => path.startsWith(`${candidate}/`))
  const drive = root ? mountFolder(root, path) : null
  let listed: string | null = null
  if (io.platform === 'linux') {
    try {
      listed = fstabFolder(await (io.fstab ?? readHostFstab)(), path)
    } catch {
      return { path, state: 'unknown' }
    }
  }
  if (!listed && !drive) {
    return io.platform === 'linux' && !root ? emptyTopFolder(path, io) : null
  }
  const fold = (value: string) => (io.platform === 'darwin' ? value.toLowerCase() : value)
  let mounts: string[]
  try {
    const points = await io.hostMounts()
    mounts = points.filter((point) => fold(path).startsWith(fold(`${point}/`)))
  } catch {
    return { path: listed ?? drive ?? path, state: 'unknown' }
  }
  const mountedFrom = (folder: string) =>
    mounts.some((point) => fold(`${point}/`).startsWith(fold(`${folder}/`)))
  if (listed && !mountedFrom(listed)) {
    return unmountedFolder(listed)
  }
  // BAD-2226: a mounted fstab folder above the drive's own says nothing about the drive.
  if (!root || !drive || mounts.some((point) => fold(point).startsWith(fold(`${root}/`)))) {
    return null
  }
  if (!mountedFrom(root)) {
    return unmountedFolder(drive)
  }
  // A disk at /mnt itself: a folder of it that is gone or empty may be where another was mounted.
  const below = drive === path ? null : await unmountedFolder(drive)
  return below?.state === 'not-mounted' ? { path: drive, state: 'unknown' } : null
}
