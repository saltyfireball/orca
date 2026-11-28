// Command guards (FORK.md, BAD-892, BAD-955): reading a plain `orca worktree rm` request from its
// text. Pure; the host resolves the selector and decides.
import type { SimpleCommand } from './command-guards-shell'

/** What `orca worktree rm` asked for, read from its text; the host resolves it (BAD-892). */
export type OwnWorktreeRemovalRequest = {
  selector: string
  deleteBranch: boolean
}

const OWN_REMOVAL_VALUE_FLAGS = new Set(['--worktree'])
const OWN_REMOVAL_BOOLEAN_FLAGS = new Set(['--delete-branch', '--json'])

/**
 * The selector and branch choice of a plain `orca worktree rm`: only --worktree, --delete-branch
 * and --json, a selector that holds no variable or substitution, nothing piped in. Anything else
 * (force flags, hooks, hosts, a second argument) is not a request the host may decide on.
 */
export function readOwnWorktreeRemoval(
  call: Pick<SimpleCommand, 'args' | 'stdinArgs'>
): OwnWorktreeRemovalRequest | null {
  const rest = call.args.slice(call.args.findIndex((arg) => !arg.startsWith('-')) + 2)
  let selector: string | null = null
  let deleteBranch = false
  for (let i = 0; i < rest.length; i += 1) {
    const [flag, inline] = rest[i].split(/=(.*)/s)
    if (OWN_REMOVAL_VALUE_FLAGS.has(flag)) {
      const value = inline !== undefined ? inline : rest[(i += 1)]
      if (selector !== null || value === undefined || value === '' || /[$`]/.test(value)) {
        return null
      }
      selector = value
    } else if (OWN_REMOVAL_BOOLEAN_FLAGS.has(rest[i])) {
      deleteBranch = deleteBranch || rest[i] === '--delete-branch'
    } else {
      return null
    }
  }
  return selector === null || call.stdinArgs ? null : { selector, deleteBranch }
}

/**
 * BAD-955: `--force` is the one flag a bot adds to an otherwise plain own-workspace removal (the
 * bundled skill guide shows it), and it keeps the refusal. Say so, so the refusal is not a dead end.
 */
export function forceOnlyHint(
  call: Pick<SimpleCommand, 'args' | 'stdinArgs'>,
  ownRemoval: OwnWorktreeRemovalRequest | null
): string {
  if (ownRemoval || !call.args.includes('--force')) {
    return ''
  }
  const plain = readOwnWorktreeRemoval({
    ...call,
    args: call.args.filter((a) => a !== '--force')
  })
  return plain
    ? ' --force is never allowed here. A bot may remove its own idle, clean workspace with the same command without --force (orca worktree rm --worktree <selector>).'
    : ''
}
