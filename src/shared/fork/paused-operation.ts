// BAD-2144: a Git operation paused in a checkout, and the edits its autostash set aside. Neither shows
// in `git status`, and both live in the checkout's own Git folder, which a delete takes away.
import type { WorktreeMoveOperation } from './worktree-move/worktree-move-in-progress'

export type PausedOperation = {
  /** Null when only an autostash is left. */
  operation: WorktreeMoveOperation | null
  autostash: boolean
}

export function pausedOperationWords({ operation, autostash }: PausedOperation): string {
  if (!operation) {
    return 'edits Git set aside (an autostash)'
  }
  return `a paused ${operation}${autostash ? ' with edits Git set aside' : ''}`
}
