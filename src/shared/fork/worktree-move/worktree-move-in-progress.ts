// BAD-1593: a merge, rebase, cherry-pick, revert or bisect in progress lives in the source's git
// directory and index, which a move does not carry; its files would arrive as plain edits.

export type WorktreeMoveOperation = 'merge' | 'rebase' | 'am' | 'cherry-pick' | 'revert' | 'bisect'

export type WorktreeMoveInProgress = {
  /** Null when files are unmerged with no operation recorded (a conflicted stash pop or checkout -m). */
  operation: WorktreeMoveOperation | null
  /** Unmerged paths, capped; see the count. */
  unmerged: string[]
  unmergedCount: number
}

export const WORKTREE_MOVE_LISTED_UNMERGED = 5

export const WORKTREE_MOVE_OPERATION_ENDS: Record<WorktreeMoveOperation, string> = {
  merge: 'resolve the conflicts and git commit, or git merge --abort',
  rebase: 'git rebase --continue after resolving, or git rebase --abort',
  am: 'git am --continue after resolving, or git am --abort',
  'cherry-pick': 'git cherry-pick --continue after resolving, or git cherry-pick --abort',
  revert: 'git revert --continue after resolving, or git revert --abort',
  bisect: 'git bisect reset'
}

/** The refusal text, the same for orca worktree move and the app's Move dialog. */
export function worktreeMoveInProgressMessage(state: WorktreeMoveInProgress): string {
  const shown = state.unmerged.join(', ')
  const more =
    state.unmergedCount > state.unmerged.length
      ? ` and ${state.unmergedCount - state.unmerged.length} more`
      : ''
  const files = state.unmergedCount > 0 ? ` with unmerged files (${shown}${more})` : ''
  if (!state.operation) {
    return `The workspace has unmerged files (${shown}${more}). A move would carry the conflict markers as plain edits. Resolve them and git add them first.`
  }
  const article = state.operation === 'am' ? 'An' : 'A'
  const name = state.operation === 'am' ? 'am (patch apply)' : state.operation
  return `${article} ${name} is in progress in the workspace${files}. A move would carry its files as plain edits and the target would not know about the ${state.operation}. Finish it first: ${WORKTREE_MOVE_OPERATION_ENDS[state.operation]}.`
}
