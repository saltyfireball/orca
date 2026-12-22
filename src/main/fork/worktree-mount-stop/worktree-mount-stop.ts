// BAD-2007: a workspace delete stops before a disk or bind mount inside the tree, whose files live elsewhere.
// BAD-2060: Windows (mountvol) and WSL guest paths (the guest's mountinfo) are read too.
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-exec-args'
import { runWslExe } from '../../wsl/execution/wsl-exe-process'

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
  /** A WSL guest folder's real path, and the guest's mount points. */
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

const HOST_MOUNT_IO: ForkMountIo = {
  platform: process.platform,
  realpath: (path) => realpath(path),
  hostMounts: readHostMountPoints,
  wslRealpath: async (distro, path) => {
    // -m: a folder already gone still resolves, so only a guest that cannot answer fails.
    const real = (await runWslExe(buildWslExecArgs(distro, ['realpath', '-m', '--', path]))).trim()
    if (!real.startsWith('/')) {
      throw new Error(`no real path for ${path} in ${distro}`)
    }
    return real
  },
  wslMounts: async (distro) =>
    parseLinuxMountInfo(await runWslExe(buildWslExecArgs(distro, ['cat', '/proc/self/mountinfo'])))
}

function refuseUnread(root: string, error: unknown): Error {
  return new Error(
    `Refusing to delete ${root}: could not read the mount table to check for mounted disks inside it (${error instanceof Error ? error.message : String(error)}).`
  )
}

/** Mounts strictly below `root`, as real paths: the host's on Linux, macOS and Windows (BAD-2060),
 *  and the guest's for a WSL guest path. */
export async function forkMountsBelow(root: string, io: ForkMountIo = HOST_MOUNT_IO): Promise<string[]> {
  const wsl = io.platform === 'win32' ? parseWslUncPath(root) : null
  if (wsl) {
    // The guest's own tree, read inside the guest; a guest that cannot answer refuses.
    try {
      const real = await io.wslRealpath(wsl.distro, wsl.linuxPath)
      return below(real, await io.wslMounts(wsl.distro), '/', false)
    } catch (error) {
      throw refuseUnread(root, error)
    }
  }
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
    ? below(real.replace(/\//g, '\\'), points, '\\', true)
    : below(real, points, '/', io.platform === 'darwin')
}

function below(real: string, points: string[], separator: string, foldCase: boolean): string[] {
  const fold = (path: string) => (foldCase ? path.toLowerCase() : path)
  const prefix = fold(real.endsWith(separator) ? real : `${real}${separator}`)
  return points.filter((point) => fold(point).startsWith(prefix)).sort()
}

export async function forkRefuseMountsBelow(
  root: string,
  io: ForkMountIo = HOST_MOUNT_IO
): Promise<void> {
  const mounts = await forkMountsBelow(root, io)
  if (mounts.length > 0) {
    throw new Error(
      `Refusing to delete ${root}: something is mounted inside it (${mounts.join(', ')}). Its files live on another disk or folder and would be deleted with the workspace. Unmount it, then delete again.`
    )
  }
}
