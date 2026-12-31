// BAD-2308: a network or shared folder can report bsize 1 MB while it counts its blocks in 4 KB
// (frsize). Read by bsize, 1 GB free of 100 GB looks like 256 GB of 25 TB, and no low-disk check ever
// fires. Each of the five reads, with only the system call stood in.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { volumeSpace } from '#shared/fork/volume-space'
import { createHostEnvironmentDoctorDeps } from '../../environment-doctor/environment-doctor-host'
import { journalSqlStorageFailure } from '../../native-chat/agent-session-journal/sql-writer/journal-sql-full-disk'
import {
  CheckpointDiskSpaceError,
  diskSpaceCheck
} from '../../native-chat/checkpoints/git/git-checkpoint-disk-space'
import { readPerfNoticeSignals } from '../../perf-notices/perf-notice-signals'
import { readVolumeFreeSpace } from './free-space-read'

const { statfs } = vi.hoisted(() => ({ statfs: vi.fn() }))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<object>()),
  statfs: async () => statfs()
}))
vi.mock('node:fs', async (original) => ({ ...(await original<object>()), statfsSync: statfs }))

const GB = 1024 ** 3
const SHARE = { bsize: 1024 ** 2, frsize: 4096, blocks: 26_214_400, bavail: 262_144 }
const NEARLY_FULL = { freeBytes: GB, totalBytes: 100 * GB }

beforeEach(() => {
  statfs.mockReset()
  statfs.mockReturnValue(SHARE)
})

describe('free space on a volume whose frsize is not its bsize (BAD-2308)', () => {
  it('counts by frsize, and by bsize when frsize is missing or 0', () => {
    expect(volumeSpace(SHARE)).toEqual(NEARLY_FULL)
    const local = { bsize: 4096, blocks: 26_214_400, bavail: 262_144 }
    expect(volumeSpace(local)).toEqual(NEARLY_FULL)
    expect(volumeSpace({ ...local, frsize: 0 })).toEqual(NEARLY_FULL)
  })

  it('is what the create stop, the window notice and the doctor read', async () => {
    expect(await readVolumeFreeSpace(tmpdir())).toEqual(NEARLY_FULL)
    const repo = { id: 'r1', path: join(tmpdir(), 'repo'), displayName: 'repo', kind: 'git' }
    const store = {
      getRepos: () => [repo],
      getSettings: () => getDefaultSettings(tmpdir()),
      getAllWorktreeMetaForHost: () => ({}),
      getProjects: () => []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads these fields only.
    expect(await readPerfNoticeSignals(store as never)).toEqual({ disk: NEARLY_FULL })
    expect(await createHostEnvironmentDoctorDeps({}).freeBytes(tmpdir())).toBe(GB)
  })

  it("refuses a chat's checkpoint and names a full journal disk", async () => {
    await expect(diskSpaceCheck(tmpdir(), tmpdir())([])).rejects.toThrow(CheckpointDiskSpaceError)
    // 40 MB left: under the journal's 64 MB, and 10 GB when read by bsize.
    statfs.mockReturnValue({ ...SHARE, bavail: 10_240 })
    const cannotOpen = Object.assign(new Error('unable to open database file'), { errcode: 14 })
    expect(journalSqlStorageFailure(cannotOpen, tmpdir()).code).toBe('ENOSPC')
  })
})
