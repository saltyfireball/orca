// BAD-2101: when a missing path counts as being on a drive that is not connected.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { missingPathDrive, type MissingDriveIo } from './lost-work-missing-drive'

// The mount folders belong to root, so reads below them are sent to a temp folder.
const disk = vi.hoisted(() => ({ root: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const at = (path: string) => (path.startsWith(disk.root) ? path : `${disk.root}${path}`)
  return {
    ...real,
    lstat: (path: string) => real.lstat(at(path)),
    readdir: (path: string) => real.readdir(at(path))
  }
})
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  userInfo: () => ({ username: 'sam' })
}))

const io = (platform: NodeJS.Platform, ...points: string[]): MissingDriveIo => ({
  platform,
  hostMounts: async () => ['/', '/run', ...points]
})

beforeEach(async () => {
  disk.root = await mkdtemp(join(tmpdir(), 'orca-missing-drive-'))
})
afterEach(async () => {
  await rm(disk.root, { recursive: true, force: true })
})

describe('missingPathDrive', () => {
  it.each<[NodeJS.Platform, string, string]>([
    ['darwin', '/Volumes/Work Disk/wt', '/Volumes/Work Disk'],
    ['linux', '/mnt/usb/repos/wt', '/mnt/usb'],
    ['linux', '/media/usb/wt', '/media/usb'],
    ['linux', '/media/sam/USB/wt', '/media/sam/USB'],
    ['linux', '/run/media/sam/USB/wt', '/run/media/sam/USB']
  ])('%s: %s is on a drive that is not mounted', async (platform, path, folder) => {
    expect(await missingPathDrive(path, io(platform))).toEqual({
      path: folder,
      state: 'not-mounted'
    })
    // The empty mount point fstab leaves behind.
    await mkdir(join(disk.root, folder), { recursive: true })
    expect(await missingPathDrive(path, io(platform))).toEqual({
      path: folder,
      state: 'not-mounted'
    })
  })

  it.each<[NodeJS.Platform, string, string]>([
    ['darwin', '/Volumes/Disk/wt', '/Volumes/disk'],
    ['linux', '/mnt/usb/wt', '/mnt/usb'],
    ['linux', '/mnt/usb/wt', '/mnt'],
    ['linux', '/mnt/nas/share/wt', '/mnt/nas/share']
  ])('%s: %s with a mount at %s is just gone', async (platform, path, point) => {
    expect(await missingPathDrive(path, io(platform, point))).toBeNull()
  })

  it('a mount with a longer name, or below the missing path, is another drive', async () => {
    const drive = { path: '/mnt/usb', state: 'not-mounted' }
    expect(await missingPathDrive('/mnt/usb/wt', io('linux', '/mnt/usb2'))).toEqual(drive)
    expect(await missingPathDrive('/mnt/usb/wt', io('linux', '/mnt/usb/wt/data'))).toEqual(drive)
  })

  it('does not claim a drive is unmounted when it cannot tell', async () => {
    const unknown = { path: '/mnt/usb', state: 'unknown' }
    const unreadable: MissingDriveIo = {
      platform: 'linux',
      hostMounts: () => Promise.reject(new Error('no table'))
    }
    expect(await missingPathDrive('/mnt/usb/wt', unreadable)).toEqual(unknown)

    // A folder with files in it may be a plain folder on this disk.
    await mkdir(join(disk.root, '/mnt/usb'), { recursive: true })
    await writeFile(join(disk.root, '/mnt/usb/notes.txt'), 'x')
    expect(existsSync(join(disk.root, '/mnt/usb/notes.txt'))).toBe(true)
    expect(await missingPathDrive('/mnt/usb/wt', io('linux'))).toEqual(unknown)
  })

  it('says nothing for other folders and other platforms', async () => {
    expect(await missingPathDrive('/home/sam/wt', io('linux'))).toBeNull()
    expect(await missingPathDrive('/mnt2/usb/wt', io('linux'))).toBeNull()
    expect(await missingPathDrive('/Volumes/Disk/wt', io('linux'))).toBeNull()
    expect(await missingPathDrive('C:\\work\\wt', io('win32'))).toBeNull()
  })
})
