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
  const at = (path: string) => (path.startsWith(disk.root) ? path : `${disk.root}/${path}`)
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
  hostMounts: async () => ['/', '/run', ...points],
  fstab: async () => ''
})

const FSTAB = `# <file system> <mount point> <type> <options> <dump> <pass>
UUID=0000-aaaa /                 ext4  defaults 0 1
UUID=0000-bbbb none              swap  sw       0 0
UUID=0000-cccc /srv              ext4  defaults 0 2
UUID=0000-dddd /srv/work\\040disk ext4  noauto   0 2
`
const fstabIo = (...points: string[]): MissingDriveIo => ({
  ...io('linux', ...points),
  fstab: async () => FSTAB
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
      ...io('linux'),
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
    await mkdir(join(disk.root, '/home/sam'), { recursive: true })
    expect(await missingPathDrive('/home/sam/wt', io('linux'))).toBeNull()
    expect(await missingPathDrive('/home/sam/wt', io('darwin'))).toBeNull()
    expect(await missingPathDrive('\\\\wsl.localhost\\Ubuntu\\home\\wt', io('win32'))).toBeNull()
  })
})

// BAD-2137
describe('missingPathDrive on Windows', () => {
  it('names the drive letter of a drive that is offline, and nothing for one that is there', async () => {
    await mkdir(join(disk.root, 'C:\\'))
    expect(await missingPathDrive('D:\\work\\wt', io('win32'))).toEqual({
      path: 'D:',
      state: 'not-mounted'
    })
    expect(await missingPathDrive('d:/work/wt', io('win32'))).toEqual({
      path: 'd:',
      state: 'not-mounted'
    })
    expect(await missingPathDrive('C:\\work\\wt', io('win32'))).toBeNull()
  })

  it('names a network share that does not answer', async () => {
    const path = '\\\\nas\\work\\wt'
    expect(await missingPathDrive(path, io('win32'))).toEqual({
      path: '\\\\nas\\work',
      state: 'not-mounted'
    })
  })
})

// BAD-2137
describe('missingPathDrive on Linux outside the usual mount folders', () => {
  it('names an unmounted fstab folder, the deepest one that holds the path', async () => {
    await mkdir(join(disk.root, '/srv/other'), { recursive: true })
    const work = { path: '/srv/work disk', state: 'not-mounted' }
    expect(await missingPathDrive('/srv/work disk/wt', fstabIo('/srv'))).toEqual(work)
    expect(
      await missingPathDrive('/srv/work disk/wt', fstabIo('/srv', '/srv/work disk'))
    ).toBeNull()
    expect(await missingPathDrive('/srv/other/wt', fstabIo('/srv'))).toBeNull()
    expect(await missingPathDrive('/srv/other/wt', fstabIo())).toEqual({
      path: '/srv',
      state: 'unknown'
    })
  })

  it('cannot tell when the whole top folder is gone or empty, and can when it holds files', async () => {
    const unknown = { path: '/data', state: 'unknown' }
    expect(await missingPathDrive('/data/wt', io('linux'))).toEqual(unknown)
    await mkdir(join(disk.root, '/data'))
    expect(await missingPathDrive('/data/wt', io('linux'))).toEqual(unknown)
    expect(await missingPathDrive('/data/wt', io('linux', '/data'))).toBeNull()
    await writeFile(join(disk.root, '/data/notes.txt'), 'x')
    expect(await missingPathDrive('/data/wt', io('linux'))).toBeNull()
  })

  it('cannot tell when fstab cannot be read', async () => {
    const unreadable: MissingDriveIo = {
      ...io('linux'),
      fstab: () => Promise.reject(new Error('denied'))
    }
    await mkdir(join(disk.root, '/srv/other'), { recursive: true })
    expect(await missingPathDrive('/srv/wt', unreadable)).toEqual({
      path: '/srv/wt',
      state: 'unknown'
    })
  })
})

// BAD-2226
describe('missingPathDrive when fstab lists a folder above the drive', () => {
  const listing = (folder: string, ...points: string[]): MissingDriveIo => ({
    ...io('linux', ...points),
    fstab: async () => `/dev/disk/cloud/scratch-part1 ${folder} auto defaults,nofail 0 2`
  })

  it('names the listed folder while nothing is mounted there', async () => {
    expect(await missingPathDrive('/mnt/usb/wt', listing('/mnt'))).toEqual({
      path: '/mnt',
      state: 'not-mounted'
    })
    await mkdir(join(disk.root, '/mnt/other'), { recursive: true })
    expect(await missingPathDrive('/mnt/usb/wt', listing('/mnt'))).toEqual({
      path: '/mnt',
      state: 'unknown'
    })
    expect(await missingPathDrive('/mnt/usb/wt', listing('/mnt', '/mnt/usb'))).toBeNull()
  })

  it('still asks about a drive below a listed folder that is mounted', async () => {
    const unplugged = { path: '/run/media/sam/USB', state: 'not-mounted' }
    expect(await missingPathDrive('/run/media/sam/USB/wt', listing('/run'))).toEqual(unplugged)
    const plugged = listing('/run', '/run/media/sam/USB')
    expect(await missingPathDrive('/run/media/sam/USB/wt', plugged)).toBeNull()
  })

  it.each([listing('/mnt', '/mnt'), io('linux', '/mnt')])(
    'cannot tell when a disk is at /mnt and the folder below it is gone or empty',
    async (mounted) => {
      const unknown = { path: '/mnt/usb', state: 'unknown' }
      expect(await missingPathDrive('/mnt/usb/wt', mounted)).toEqual(unknown)
      await mkdir(join(disk.root, '/mnt/usb'), { recursive: true })
      expect(await missingPathDrive('/mnt/usb/wt', mounted)).toEqual(unknown)
      expect(await missingPathDrive('/mnt/usb', mounted)).toBeNull()
      await writeFile(join(disk.root, '/mnt/usb/notes.txt'), 'x')
      expect(await missingPathDrive('/mnt/usb/wt', mounted)).toBeNull()
    }
  )
})
