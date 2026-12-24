// BAD-2007: a workspace delete stops before a disk or bind mount inside the tree, whose files live elsewhere.
// BAD-2060: Windows (mountvol) and WSL guest paths (the guest's mountinfo) are read too.
// BAD-2082: a checkout whose project runs in WSL is checked in that distro, a Windows drive path too.
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-exec-args'
import { runWslExe } from '../../wsl/execution/wsl-exe-process'
import { resolveWslGuestPath } from '../../wsl/filesystem/wsl-guest-drive-path'

const execFileAsync = promisify(execFile)

/** Mount points from /proc/self/mountinfo (field 5, octal-escaped by the kernel). */
export function parseLinuxMountInfo(text: string): string[] {
  const points: string[] = []
  for (const line of text.split('\n')) {
    const field = line.split(' ')[4]
    if (field) {
      points.push(
        field.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(Number.parseInt(octal, 8)))
      )
    }
  }
  return points
}

/** Mount points from macOS `mount`: `<device> on <path> (<options>)`. */
export function parseDarwinMountOutput(text: string): string[] {
  const points: string[] = []
  for (const line of text.split('\n')) {
    const start = line.indexOf(' on ')
    const end = line.lastIndexOf(' (')
    if (start !== -1 && end > start) {
      points.push(line.slice(start + 4, end))
    }
  }
  return points
}

/** Folders a volume is mounted at, from Windows `mountvol`: each volume line is followed by its
 *  drive letters and folders, indented; nothing else in the output starts with a drive. */
export function parseMountvolOutput(text: string): string[] {
  const points: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const path = line.trim()
    if (line !== path && /^[A-Za-z]:\\/.test(path)) {
      points.push(path.length > 3 ? path.replace(/\\+$/, '') : path)
    }
  }
  return points
}

/** How the host's mounts are read; tests pass their own. */
export type ForkMountIo = {
  platform: NodeJS.Platform
  realpath: (path: string) => Promise<string>
  /** Mount points of this host (Linux, macOS) or of Windows (folders a volume is mounted at). */
  hostMounts: () => Promise<string[]>
  /** The real path in a WSL guest of a guest folder or a Windows drive path, and the guest's mounts. */
  wslRealpath: (distro: string, path: string) => Promise<string>
  wslMounts: (distro: string) => Promise<string[]>
}

async function readHostMountPoints(): Promise<string[]> {
  if (process.platform === 'linux') {
    return parseLinuxMountInfo(await readFile('/proc/self/mountinfo', 'utf8'))
  }
  if (process.platform === 'win32') {
    // Without arguments mountvol prints its usage and then every volume with its mount paths; its
    // exit code is not documented, so a listing on stdout counts either way.
    const stdout = await execFileAsync(windowsSystem32Binary('mountvol.exe'), [], {
      timeout: 10_000,
      windowsHide: true
    }).then(
      (result) => result.stdout,
      (error: { stdout?: string; killed?: boolean }) => {
        if (!error.killed && error.stdout?.includes('\\\\?\\Volume{')) {
          return error.stdout
        }
        throw error
      }
    )
    return parseMountvolOutput(stdout)
  }
  const { stdout } = await execFileAsync('/sbin/mount', [], { timeout: 10_000 })
  return parseDarwinMountOutput(stdout)
}

export const FORK_HOST_MOUNT_IO: ForkMountIo = {
  platform: process.platform,
  realpath: (path) => realpath(path),
  hostMounts: readHostMountPoints,
  wslRealpath: async (distro, path) => {
    // -m: a folder already gone still resolves, so only a guest that cannot answer fails.
    const guest = await resolveWslGuestPath(distro, path)
    const real = (await runWslExe(buildWslExecArgs(distro, ['realpath', '-m', '--', guest]))).trim()
    if (!real.startsWith('/')) {
      throw new Error(`no real path for ${path} in ${distro}`)
    }
    return real
  },
  wslMounts: async (distro) =>
    parseLinuxMountInfo(await runWslExe(buildWslExecArgs(distro, ['cat', '/proc/self/mountinfo'])))
}

/** A delete stopped by a mount inside, or by a table that could not be read (BAD-2083: callers that
 *  hide other delete errors let this one through). */
export class ForkMountRefusal extends Error {}

function refuseUnread(root: string, error: unknown): Error {
  return new ForkMountRefusal(
    `Refusing to delete ${root}: could not read the mount table to check for mounted disks inside it (${error instanceof Error ? error.message : String(error)}).`
  )
}

/** Mounts strictly below `root`, as real paths: the host's on Linux, macOS and Windows (BAD-2060),
 *  and the guest's for a WSL guest path. `wslDistro` is the distro git runs in for this checkout
 *  (BAD-2082): a drive path is then read in both, since a delete in the guest walks its mounts. */
export async function forkMountsBelow(
  root: string,
  io: ForkMountIo = FORK_HOST_MOUNT_IO,
  wslDistro?: string,
  orAt = false
): Promise<string[]> {
  const wsl = io.platform === 'win32' ? parseWslUncPath(root) : null
  const distro = io.platform === 'win32' ? (wsl?.distro ?? wslDistro) : undefined
  const guest = distro ? await guestMountsBelow(root, wsl?.linuxPath ?? root, distro, io, orAt) : []
  return wsl ? guest : [...guest, ...(await hostMountsBelow(root, io, orAt))]
}

/** The guest's own tree, read inside the guest; a guest that cannot answer refuses. */
async function guestMountsBelow(
  root: string,
  path: string,
  distro: string,
  io: ForkMountIo,
  orAt: boolean
): Promise<string[]> {
  try {
    const real = await io.wslRealpath(distro, path)
    // Windows drives fold case in the guest too.
    return below(real, await io.wslMounts(distro), '/', /^[A-Za-z]:[\\/]/.test(path), orAt)
  } catch (error) {
    throw refuseUnread(root, error)
  }
}

async function hostMountsBelow(root: string, io: ForkMountIo, orAt: boolean): Promise<string[]> {
  if (io.platform !== 'darwin' && io.platform !== 'linux' && io.platform !== 'win32') {
    return []
  }
  const real = await io.realpath(root).catch(() => null)
  if (!real) {
    return []
  }
  let points: string[]
  try {
    points = await io.hostMounts()
  } catch (error) {
    throw refuseUnread(root, error)
  }
  return io.platform === 'win32'
    ? below(real.replace(/\//g, '\\'), points, '\\', true, orAt)
    : below(real, points, '/', io.platform === 'darwin', orAt)
}

function below(
  real: string,
  points: string[],
  separator: string,
  foldCase: boolean,
  orAt: boolean
): string[] {
  const fold = (path: string) => (foldCase ? path.toLowerCase() : path)
  const prefix = fold(real.endsWith(separator) ? real : `${real}${separator}`)
  return points
    .filter((point) => fold(point).startsWith(prefix) || (orAt && fold(point) === fold(real)))
    .sort()
}

export async function forkRefuseMountsBelow(
  root: string,
  io: ForkMountIo = FORK_HOST_MOUNT_IO,
  wslDistro?: string
): Promise<void> {
  const mounts = await forkMountsBelow(root, io, wslDistro)
  if (mounts.length > 0) {
    throw new ForkMountRefusal(
      `Refusing to delete ${root}: something is mounted inside it (${mounts.join(', ')}). Its files live on another disk or folder and would be deleted with the workspace. Unmount it, then delete again.`
    )
  }
}

/** Mounts at or below each folder asked about (BAD-2083), over one read of the mount table: the
 *  folder itself may be the mount, since a reclaim deletes it from inside a workspace that stays. */
export function forkMountReader(
  io: ForkMountIo = FORK_HOST_MOUNT_IO
): (folder: string) => Promise<string[]> {
  let host: Promise<string[]> | undefined
  const guests = new Map<string, Promise<string[]>>()
  const once: ForkMountIo = {
    ...io,
    hostMounts: () => (host ??= io.hostMounts()),
    wslMounts: (distro) => {
      const read = guests.get(distro) ?? io.wslMounts(distro)
      guests.set(distro, read)
      return read
    }
  }
  return (folder) => forkMountsBelow(folder, once, undefined, true)
}
