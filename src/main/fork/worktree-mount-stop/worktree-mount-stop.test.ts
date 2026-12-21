// BAD-2007: a workspace delete never empties a disk or bind mount inside the tree.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { removeLocalWorktreePath } from '../../workspaces/removal/local-worktree-filesystem'
import { renameDirectoryToWorktreeTrash } from '../../workspaces/removal/worktree-trash-rename'
import { parseDarwinMountOutput, parseLinuxMountInfo } from './worktree-mount-stop'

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
