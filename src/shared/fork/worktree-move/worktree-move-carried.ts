// BAD-1550 (FORK.md "Worktree move"): what a workspace move carried, from the source's own index,
// as the CLI and the desktop report it.
import type { RpcMethodName } from '../../rpc-contract/rpc-params-catalog.generated'
import { stripWorktreeMoveControlChars as clean } from './worktree-move-ref'
import {
  WORKTREE_MOVE_LISTED_FILES,
  type WorktreeMoveCarried,
  type WorktreeMoveExportResult,
  type WorktreeMoveImportResult
} from './worktree-move-wire'

/** BAD-1550: staged, unstaged and untracked paths from `git status --porcelain=v1 -z`. */
export function worktreeMoveStatusLists(status: string): Omit<WorktreeMoveCarried, 'commits'> {
  const all = { staged: [] as string[], unstaged: [] as string[], untracked: [] as string[] }
  const entries = status.split('\0')
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry.length < 4) {
      continue
    }
    const [x, y, path] = [entry[0], entry[1], entry.slice(3)]
    if (x === 'R' || x === 'C') {
      // A rename's or copy's source path follows as its own entry.
      index += 1
    }
    if (x === '?' && y === '?') {
      all.untracked.push(path)
      continue
    }
    if (x !== ' ' && x !== '!') {
      all.staged.push(path)
    }
    if (y !== ' ' && y !== '!') {
      all.unstaged.push(path)
    }
  }
  const cap = (list: string[]) => list.slice(0, WORKTREE_MOVE_LISTED_FILES)
  return {
    staged: cap(all.staged),
    unstaged: cap(all.unstaged),
    untracked: cap(all.untracked),
    counts: {
      staged: all.staged.length,
      unstaged: all.unstaged.length,
      untracked: all.untracked.length
    }
  }
}

/** What arrived: staged only once restaged, files only once the patch applied. */
export function worktreeMoveCarriedOutcome(
  exported: WorktreeMoveExportResult,
  imported: WorktreeMoveImportResult
): WorktreeMoveCarried | null {
  const carried = exported.carried
  if (!carried) {
    return null
  }
  const files = imported.patch.kind === 'applied'
  const restaged = files && (imported.staged?.kind === 'applied' || !exported.staged)
  const names = (list: string[]) => list.map(clean)
  return {
    commits: carried.commits,
    staged: restaged ? names(carried.staged) : [],
    unstaged: files ? names(carried.unstaged) : [],
    untracked: files ? names(carried.untracked) : [],
    counts: {
      staged: restaged ? carried.counts.staged : 0,
      unstaged: files ? carried.counts.unstaged : 0,
      untracked: files ? carried.counts.untracked : 0
    }
  }
}

/** BAD-1550: one line of what a move carried, for the CLI and the desktop's result. */
export function worktreeMoveCarriedSummary(carried: WorktreeMoveCarried): string {
  return `Carried: ${carried.commits} commit(s) on no remote, ${carried.counts.staged} staged, ${carried.counts.unstaged} unstaged, ${carried.counts.untracked} untracked file(s).`
}

/** BAD-1589: the source's review base for the target's import, with the target's move ticket
 * (BAD-1620); nothing when the source has no base. */
export function carriedBaseParam(
  exported: WorktreeMoveExportResult,
  moveTicket: string | null
): {
  creationBase?: { ref: string; sha: string }
  moveTicket?: string
} {
  if (!exported.creationBase) {
    return {}
  }
  return { creationBase: exported.creationBase, ...(moveTicket ? { moveTicket } : {}) }
}

/** BAD-1620: the target's ticket for this move, asked before its create so the ticket is older
 * than the workspace; null from an older target, which keeps no ticket. */
export async function beginMoveOnTarget(
  call: (
    side: 'target',
    method: RpcMethodName,
    params: Record<string, unknown>
  ) => Promise<unknown>,
  repo: string,
  branch: string
): Promise<string | null> {
  try {
    // BAD-1689: the ticket names the workspace the create makes; an agent's call waits for a person.
    const reply = (await call('target', 'fork.worktreeMove.begin', { repo, branch })) as {
      moveTicket?: unknown
    } | null
    return typeof reply?.moveTicket === 'string' ? reply.moveTicket : null
  } catch {
    return null
  }
}

/** BAD-1589: a warning when the target did not keep the source's review base. */
export function carriedBaseWarnings(
  exported: WorktreeMoveExportResult,
  imported: WorktreeMoveImportResult
): string[] {
  if (!exported.creationBase || imported.creationBase === 'kept') {
    return []
  }
  return [
    imported.creationBase === 'not-kept'
      ? "The target did not keep the source's review base; the target read its own."
      : "The target is older and does not keep the source's review base; the target read its own."
  ]
}

/** BAD-1550: a warning when what was staged on the source arrived unstaged. */
export function stagedWarnings(
  exported: WorktreeMoveExportResult,
  imported: WorktreeMoveImportResult
): string[] {
  const staged = imported.staged
  if (!exported.staged || imported.patch.kind !== 'applied' || staged?.kind === 'applied') {
    return []
  }
  return [
    staged?.kind === 'failed'
      ? `What was staged on the source is unstaged on the target (${clean(staged.error)}).`
      : 'The target is older and does not restage: what was staged on the source is unstaged there.'
  ]
}
