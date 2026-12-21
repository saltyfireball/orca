// BAD-2007: a workspace delete stops before a disk or bind mount inside the tree, whose files live elsewhere.
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'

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

async function readMountPoints(): Promise<string[]> {
  if (process.platform === 'linux') {
    return parseLinuxMountInfo(await readFile('/proc/self/mountinfo', 'utf8'))
  }
  const { stdout } = await execFileAsync('/sbin/mount', [], { timeout: 10_000 })
  return parseDarwinMountOutput(stdout)
}

/** Mounts strictly below `root`, as real paths. Windows and WSL guest paths are not read. */
export async function forkMountsBelow(root: string): Promise<string[]> {
  if ((process.platform !== 'darwin' && process.platform !== 'linux') || parseWslPath(root)) {
    return []
  }
  const real = await realpath(root).catch(() => null)
  if (!real) {
    return []
  }
  const fold = (path: string) => (process.platform === 'darwin' ? path.toLowerCase() : path)
  const prefix = fold(real.endsWith('/') ? real : `${real}/`)
  let points: string[]
  try {
    points = await readMountPoints()
  } catch (error) {
    throw new Error(
      `Refusing to delete ${root}: could not read the mount table to check for mounted disks inside it (${error instanceof Error ? error.message : String(error)}).`
    )
  }
  return points.filter((point) => fold(point).startsWith(prefix)).sort()
}

export async function forkRefuseMountsBelow(root: string): Promise<void> {
  const mounts = await forkMountsBelow(root)
  if (mounts.length > 0) {
    throw new Error(
      `Refusing to delete ${root}: something is mounted inside it (${mounts.join(', ')}). Its files live on another disk or folder and would be deleted with the workspace. Unmount it, then delete again.`
    )
  }
}
