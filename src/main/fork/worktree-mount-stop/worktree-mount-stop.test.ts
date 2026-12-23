// BAD-2007: a workspace delete never empties a disk or bind mount inside the tree.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { removeLocalWorktreePath } from '../../workspaces/removal/local-worktree-filesystem'
import { renameDirectoryToWorktreeTrash } from '../../workspaces/removal/worktree-trash-rename'
import type * as MountStop from './worktree-mount-stop'
import {
  forkMountsBelow,
  forkRefuseMountsBelow,
  parseDarwinMountOutput,
  parseLinuxMountInfo,
  parseMountvolOutput,
  type ForkMountIo
} from './worktree-mount-stop'

// BAD-2082: the deletes below read this machine's table unless a test sets a made-up one.
const fake = vi.hoisted(() => ({ io: undefined as unknown }))
vi.mock('./worktree-mount-stop', async (importOriginal) => {
  const real = await importOriginal<typeof MountStop>()
  return {
    ...real,
    forkRefuseMountsBelow: (root: string, io?: ForkMountIo, wslDistro?: string) =>
      real.forkRefuseMountsBelow(root, io ?? (fake.io as ForkMountIo | undefined), wslDistro)
  }
})

const run = promisify(execFile)
installRealWorkerThreadChildProcesses()

describe('mount table parsers', () => {
  it('reads Linux mountinfo mount points with kernel escapes', () => {
    const text = [
      '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
      '95 22 8:1 /srv/data /home/a/wt/my\\040data rw,relatime shared:1 - ext4 /dev/sda1 rw',
      '96 22 0:50 / /home/a/wt/tab\\011x\\134y rw - tmpfs tmpfs rw',
      ''
    ].join('\n')
    expect(parseLinuxMountInfo(text)).toEqual(['/', '/home/a/wt/my data', '/home/a/wt/tab\tx\\y'])
  })

  it('reads macOS mount output, keeping spaces and parentheses in the path', () => {
    const text = [
      '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
      '/dev/disk4s1 on /Users/a/wt/My Disk (1) (hfs, local, nodev, nosuid, mounted by a)',
      'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)'
    ].join('\n')
    expect(parseDarwinMountOutput(text)).toEqual([
      '/',
      '/Users/a/wt/My Disk (1)',
      '/System/Volumes/Data/home'
    ])
  })
})

// BAD-2060: Windows reads mountvol's folders, a WSL guest path reads the guest's own mountinfo.
describe('the mount check on Windows and WSL', () => {
  const MOUNTVOL = [
    'Creates, deletes, or lists a volume mount point.',
    '',
    'MOUNTVOL [drive:]path VolumeName',
    '',
    'Possible values for VolumeName along with current mount points are:',
    '',
    '    \\\\?\\Volume{0a1b2c3d-0000-0000-0000-100000000000}\\',
    '        C:\\',
    '',
    '    \\\\?\\Volume{0a1b2c3d-0000-0000-0000-200000000000}\\',
    '        C:\\Work\\demo-ws\\Data Disk\\',
    '        E:\\',
    '',
    '    \\\\?\\Volume{0a1b2c3d-0000-0000-0000-300000000000}\\',
    '        *** NO MOUNT POINTS ***',
    ''
  ].join('\r\n')

  function io(overrides: Partial<ForkMountIo>): ForkMountIo {
    return {
      platform: 'win32',
      realpath: async (path) => path,
      hostMounts: async () => parseMountvolOutput(MOUNTVOL),
      wslRealpath: async (_distro, path) => path,
      wslMounts: async () => [],
      ...overrides
    }
  }

  it('reads the folders volumes are mounted at from mountvol', () => {
    expect(parseMountvolOutput(MOUNTVOL)).toEqual(['C:\\', 'C:\\Work\\demo-ws\\Data Disk', 'E:\\'])
  })

  it('refuses a Windows checkout with a volume mounted below it, in any case, and allows a plain one', async () => {
    await expect(forkRefuseMountsBelow('c:\\work\\demo-ws', io({}))).rejects.toThrow(
      'something is mounted inside it (C:\\Work\\demo-ws\\Data Disk)'
    )
    expect(await forkMountsBelow('C:/Work/demo-ws/', io({}))).toEqual([
      'C:\\Work\\demo-ws\\Data Disk'
    ])
    // The mount point itself, a sibling and a drive root are not below.
    expect(await forkMountsBelow('C:\\Work\\demo-ws\\Data Disk', io({}))).toEqual([])
    expect(await forkMountsBelow('C:\\Work\\demo-ws2', io({}))).toEqual([])
    expect(await forkMountsBelow('C:\\Work\\other', io({}))).toEqual([])
  })

  it('refuses when the Windows mount list cannot be read', async () => {
    const unreadable = io({
      hostMounts: async () => {
        throw new Error('mountvol failed')
      }
    })
    await expect(forkRefuseMountsBelow('C:\\Work\\demo-ws', unreadable)).rejects.toThrow(
      'could not read the mount table'
    )
  })

  it('reads a WSL guest path inside the guest, its real path first', async () => {
    const asked: string[] = []
    const wsl = io({
      hostMounts: async () => {
        throw new Error('the Windows list is not for a guest path')
      },
      wslRealpath: async (distro, path) => {
        asked.push(`${distro} ${path}`)
        return path.replace('/home/dev/link', '/home/dev/real')
      },
      wslMounts: async () =>
        parseLinuxMountInfo(
          [
            '22 1 8:1 / / rw - ext4 /dev/sdc rw',
            '60 22 0:40 / /mnt/c rw - 9p drvfs rw',
            '95 22 8:17 / /home/dev/real/demo-ws/data rw - ext4 /dev/sdd rw'
          ].join('\n')
        )
    })
    await expect(
      forkRefuseMountsBelow('\\\\wsl.localhost\\Ubuntu\\home\\dev\\link\\demo-ws', wsl)
    ).rejects.toThrow('something is mounted inside it (/home/dev/real/demo-ws/data)')
    expect(asked).toEqual(['Ubuntu /home/dev/link/demo-ws'])
    expect(await forkMountsBelow('\\\\wsl.localhost\\Ubuntu\\home\\dev\\other', wsl)).toEqual([])
    const silent = io({
      wslRealpath: async () => {
        throw new Error('wsl.exe timed out')
      }
    })
    await expect(
      forkRefuseMountsBelow('\\\\wsl.localhost\\Ubuntu\\home\\dev\\demo-ws', silent)
    ).rejects.toThrow('could not read the mount table')
  })

  it("checks a drive checkout of a WSL project in the guest and in Windows' list (BAD-2082)", async () => {
    const wsl = io({
      wslRealpath: async (_distro, path) => path.replace('C:\\', '/mnt/c/').replaceAll('\\', '/'),
      wslMounts: async () => ['/', '/mnt/c', '/mnt/c/work/Bound-ws/data']
    })
    await expect(forkRefuseMountsBelow('C:\\Work\\bound-ws', wsl, 'Ubuntu')).rejects.toThrow(
      'something is mounted inside it (/mnt/c/work/Bound-ws/data)'
    )
    await expect(forkRefuseMountsBelow('C:\\Work\\demo-ws', wsl, 'Ubuntu')).rejects.toThrow(
      'something is mounted inside it (C:\\Work\\demo-ws\\Data Disk)'
    )
    await forkRefuseMountsBelow('C:\\Work\\other', wsl, 'Ubuntu')
    // With no distro the guest is never asked.
    await forkRefuseMountsBelow('C:\\Work\\bound-ws', wsl)
  })
})

let scratch = ''
let repo = ''
let worktree = ''
let mounted = ''

async function git(args: string[], cwd: string): Promise<void> {
  await run('git', ['-c', 'commit.gpgsign=false', ...args], { cwd })
}

// macOS: a disk image; Linux: a bind mount (root only). Null when this host cannot mount.
async function mountInside(target: string): Promise<string | null> {
  await mkdir(target, { recursive: true })
  try {
    if (process.platform === 'darwin') {
      const image = join(scratch, 'disk.dmg')
      await run('hdiutil', [
        'create',
        '-size',
        '4m',
        '-fs',
        'HFS+',
        '-volname',
        'mt',
        '-quiet',
        image
      ])
      await run('hdiutil', ['attach', '-nobrowse', '-quiet', '-mountpoint', target, image])
    } else if (process.platform === 'linux' && process.getuid?.() === 0) {
      const source = join(scratch, 'elsewhere')
      await mkdir(source)
      await run('mount', ['--bind', source, target])
    } else {
      return null
    }
  } catch {
    return null
  }
  return target
}

async function unmount(target: string): Promise<void> {
  await (process.platform === 'darwin'
    ? run('hdiutil', ['detach', '-quiet', target])
    : run('umount', [target]))
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-mount-stop-')))
  repo = join(scratch, 'repo')
  worktree = join(scratch, 'wt')
  await mkdir(repo)
  await git(['init', '-q'], repo)
  await git(['config', 'user.email', 'mount@example.invalid'], repo)
  await git(['config', 'user.name', 'Mount Stop'], repo)
  // An ignored folder is what a plain (unforced) git worktree remove would also delete.
  await writeFile(join(repo, '.gitignore'), 'data/\n')
  await git(['add', '-A'], repo)
  await git(['commit', '-qm', 'seed'], repo)
  await git(['worktree', 'add', '-q', worktree, '-b', 'feature'], repo)
  mounted = ''
})

afterEach(async () => {
  if (mounted) {
    await unmount(mounted).catch(() => {})
  }
  await removeTree(scratch)
})

describe('workspace delete with a mount inside', () => {
  it('refuses, names the mount and keeps its files; deletes once it is unmounted', async (ctx) => {
    const point = await mountInside(join(worktree, 'data'))
    if (!point) {
      ctx.skip()
      return
    }
    mounted = point
    const precious = join(point, 'precious.txt')
    await writeFile(precious, 'lives on another disk\n')

    const kept = () => readFile(precious, 'utf8').catch(() => 'emptied')
    const refusal = await removeWorktree(repo, worktree, true).then(
      () => 'deleted',
      (error: Error) => error.message
    )
    expect(await kept()).toBe('lives on another disk\n')
    expect(refusal).toContain(`something is mounted inside it (${point})`)

    await expect(removeLocalWorktreePath(worktree)).rejects.toThrow(
      /something is mounted inside it/
    )
    expect(await kept()).toBe('lives on another disk\n')
    await expect(renameDirectoryToWorktreeTrash(worktree)).rejects.toThrow(
      /something is mounted inside it/
    )
    expect(existsSync(worktree)).toBe(true)

    await unmount(point)
    mounted = ''
    await removeWorktree(repo, worktree, true)
    expect(existsSync(worktree)).toBe(false)
  })

  it('still deletes a plain worktree', async () => {
    await mkdir(join(worktree, 'data'))
    await writeFile(join(worktree, 'data', 'ignored.txt'), 'x\n')
    await removeWorktree(repo, worktree, true)
    expect(existsSync(worktree)).toBe(false)
  })
})

// BAD-2082: the real delete with a distro set; the guest's answers are made up, git is this host's.
describe('workspace delete of a WSL project', () => {
  let guestMounts: () => Promise<string[]>
  let asked: string[]

  beforeEach(async () => {
    asked = []
    guestMounts = async () => ['/', '/mnt/c']
    fake.io = {
      platform: 'win32',
      realpath: async (path) => path,
      hostMounts: async () => [],
      wslRealpath: async (distro, path) => {
        asked.push(distro)
        return path
      },
      wslMounts: () => guestMounts()
    } satisfies ForkMountIo
    await mkdir(join(worktree, 'data'))
    await writeFile(join(worktree, 'data', 'precious.txt'), 'lives on another disk\n')
  })

  afterEach(() => {
    fake.io = undefined
    vi.unstubAllGlobals()
  })

  const remove = (force: boolean) => removeWorktree(repo, worktree, force, { wslDistro: 'Ubuntu' })

  it.each([false, true])('keeps a checkout with a guest mount inside (force %s)', async (force) => {
    const point = join(worktree, 'data')
    guestMounts = async () => ['/', '/mnt/c', point]
    await expect(remove(force)).rejects.toThrow(`something is mounted inside it (${point})`)
    expect(existsSync(join(point, 'precious.txt'))).toBe(true)
    expect(asked).toEqual(['Ubuntu'])

    guestMounts = async () => ['/', '/mnt/c']
    await remove(force)
    expect(existsSync(worktree)).toBe(false)
  })

  it('keeps a checkout when the guest list cannot be read', async () => {
    guestMounts = async () => {
      throw new Error('wsl.exe timed out')
    }
    await expect(remove(true)).rejects.toThrow('could not read the mount table')
    expect(existsSync(join(worktree, 'data', 'precious.txt'))).toBe(true)
  })

  it('checks the guest before the direct delete of a leftover folder', async () => {
    const point = join(worktree, 'data')
    guestMounts = async () => ['/', point]
    vi.stubGlobal('process', Object.assign(Object.create(process), { platform: 'win32' }))
    await expect(removeLocalWorktreePath(worktree, { wslDistro: 'Ubuntu' })).rejects.toThrow(
      `something is mounted inside it (${point})`
    )
    expect(asked).toEqual(['Ubuntu'])
  })
})
