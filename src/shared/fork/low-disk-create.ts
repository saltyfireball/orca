// BAD-1829 (FORK.md "A new workspace on a nearly full disk"): the refusal a worktree create gets
// when the disk that would hold it is under perf-notice-signals' isDiskAlmostFull threshold. The
// app recognises it by its opening words and offers Create anyway; workers and automations read it.
import type { PerfNoticeDisk } from '../diagnostics/perf-notice-signals'

export const FORK_LOW_DISK_CREATE_MARK = 'Not enough free disk space to add a workspace'

const GB = 1024 ** 3
const gb = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`

export function forkLowDiskCreateMessage(host: string, disk: PerfNoticeDisk): string {
  return (
    `${FORK_LOW_DISK_CREATE_MARK} on ${host}: ${gb(disk.freeBytes)} free of ` +
    `${gb(disk.totalBytes)} (a new workspace needs 10 GB free, or 5% of a small disk). ` +
    'Free space with `orca workspace cleanup preview` or `orca workspace reclaim --dry-run`, then try again.'
  )
}

export function isForkLowDiskCreateRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.includes(FORK_LOW_DISK_CREATE_MARK)
}
