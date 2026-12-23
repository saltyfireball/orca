// The real mount check over a made-up mount table, for tests of the deletes that call it; nothing is
// mounted. `vi.mock('.../worktree-mount-stop', async (importOriginal) =>
//   (await import('.../made-up-mounts.test-fixture')).overMadeUpMounts(await importOriginal()))`
import { realpath } from 'node:fs/promises'
import type * as MountStop from './worktree-mount-stop'

/** Set `points` to what the table lists; `null` is a table that cannot be read. */
export const madeUpMounts: { points: string[] | null } = { points: [] }

const io: MountStop.ForkMountIo = {
  platform: 'linux',
  realpath: (path) => realpath(path),
  hostMounts: async () => {
    if (!madeUpMounts.points) {
      throw new Error('no table')
    }
    return madeUpMounts.points
  },
  wslRealpath: async (_distro, path) => path,
  wslMounts: async () => []
}

export function overMadeUpMounts(real: typeof MountStop): typeof MountStop {
  return {
    ...real,
    forkRefuseMountsBelow: (root) => real.forkRefuseMountsBelow(root, io),
    forkMountReader: () => real.forkMountReader(io)
  }
}
