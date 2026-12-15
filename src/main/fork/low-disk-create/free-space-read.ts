// BAD-1829: free and total bytes of the volume that holds `path`, read at the nearest folder that
// exists (a new workspace's folder does not yet). Its own module so tests can stand it in.
import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { PerfNoticeDisk } from '../../../shared/diagnostics/perf-notice-signals'

export async function readVolumeFreeSpace(path: string): Promise<PerfNoticeDisk> {
  let current = path
  for (;;) {
    try {
      const stats = await statfs(current)
      return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize }
    } catch (error) {
      const parent = dirname(current)
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) {
        throw error
      }
      current = parent
    }
  }
}
