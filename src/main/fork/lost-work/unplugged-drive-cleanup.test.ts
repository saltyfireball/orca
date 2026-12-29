// BAD-2127: workspace cleanup keeps a workspace whose drive is only unplugged. Real git through the
// real cleanup pass; the checkout's folder stands for a drive under /mnt, or for one fstab mounts
// elsewhere (BAD-2137), moved away to unplug it.
import { execFileSync } from 'node:child_process'
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  disposeCleanupScenarios,
  makePR,
  runCleanupScenario
} from '../../workspaces/cleanup/workspace-cleanup-removal-scenario.test-fixture'
import type * as MissingDrive from './lost-work-missing-drive'

const drive = vi.hoisted(() => ({ folder: '', place: '', mounts: ['/'] }))
vi.mock('./lost-work-missing-drive', async (importOriginal) => {
  const real = await importOriginal<typeof MissingDrive>()
  return {
    ...real,
    missingPathDrive: (path: string) =>
      real.missingPathDrive(path.replace(drive.folder, `${drive.place}/checkout`), {
        platform: 'linux',
        hostMounts: async () => drive.mounts,
        fstab: async () => 'UUID=0000-aaaa /made-up-data ext4 defaults 0 2'
      })
  }
})

installRealWorkerThreadChildProcesses()

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

afterEach(disposeCleanupScenarios)

describe.skipIf(process.platform === 'win32')('cleanup of a checkout whose folder is gone', () => {
  it.each(['/mnt/made-up-drive', '/made-up-data'])(
    'keeps it and names %s while the drive is unplugged, staged files included',
    async (place) => {
      drive.place = place
      const unplug = ({ worktreePath }: { worktreePath: string }): void => {
        writeFileSync(join(worktreePath, 'staged.txt'), 'only here\n')
        git(worktreePath, ['add', 'staged.txt'])
        renameSync(worktreePath, `${worktreePath}-unplugged`)
        drive.folder = worktreePath
      }
      const { repo, worktreePath, outcome, capturedOptions } = await runCleanupScenario({
        branch: `bot-unplugged-${place.length}`,
        pr: makePR({}),
        beforeCleanup: unplug
      })
      expect(outcome).toMatchObject({
        outcome: 'kept',
        missingDrive: { path: place, state: 'not-mounted' }
      })
      expect(capturedOptions).toBeUndefined()
      expect(git(repo.path, ['worktree', 'list'])).toContain(worktreePath)

      renameSync(`${worktreePath}-unplugged`, worktreePath)
      expect(git(worktreePath, ['status', '--porcelain'])).toBe('A  staged.txt')
    }
  )

  it('still cleans up one that was really deleted', async () => {
    drive.place = '/mnt/made-up-drive'
    drive.mounts = ['/', drive.place]
    const { repo, worktreePath, outcome } = await runCleanupScenario({
      branch: 'bot-deleted',
      pr: makePR({}),
      beforeCleanup: ({ worktreePath: path }) => {
        rmSync(path, { recursive: true })
        drive.folder = path
      }
    })
    expect(outcome).toMatchObject({ outcome: 'removed' })
    expect(existsSync(worktreePath)).toBe(false)
    expect(git(repo.path, ['worktree', 'list'])).not.toContain(worktreePath)
  })
})
