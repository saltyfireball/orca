// Worktree move (BAD-1589, FORK.md): the review base travels with a moved workspace. The source
// hands over its record; the target keeps it only for a move it began itself (BAD-1620): the runner
// asks the target for a one-use move ticket before the target creates the workspace, and the import
// keeps the base only with that ticket, on a workspace created after it was issued and within ten
// minutes. A worker that calls the import by hand on its own workspace, however new, has no ticket
// older than its workspace, so it cannot choose what its review compares with.
// BAD-1689: the ticket names the workspace the move creates (the target's repo and the branch), and
// an agent asks for one only with a person's yes, so a ticket cannot set another workspace's base.
import { randomBytes } from 'node:crypto'
import {
  readForkCreationBase,
  type ForkCreationBase
} from '../../../shared/fork/review-creation-base'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'

/** How long after Orca created the target a move may still hand it the source's base. */
export const WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS = 10 * 60 * 1000
/** Tickets kept at once; the oldest goes first (a move uses one within minutes). */
const MAX_OPEN_TICKETS = 64

/** BAD-1689: the workspace a move will create: the target's repo selector and the branch. */
export type WorktreeMoveTicketTarget = { repo: string; branch: string }

type OpenTicket = WorktreeMoveTicketTarget & { issued: number }

/** BAD-1620: move tickets this process issued and not yet used, with when each was issued. */
const openTickets = new Map<string, OpenTicket>()

/** BAD-1620: a one-use ticket for a move this host's runtime begins as its target. */
export function issueWorktreeMoveTicket(
  target: WorktreeMoveTicketTarget,
  now: () => number = Date.now
): { moveTicket: string } {
  const at = now()
  for (const [ticket, open] of openTickets) {
    if (
      at - open.issued > WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS ||
      openTickets.size >= MAX_OPEN_TICKETS
    ) {
      openTickets.delete(ticket)
    }
  }
  const moveTicket = randomBytes(32).toString('hex')
  openTickets.set(moveTicket, { repo: target.repo, branch: target.branch, issued: at })
  return { moveTicket }
}

/** Uses a ticket up: the ticket, or null for one this process never issued (or used). */
function takeTicket(ticket: string | undefined): OpenTicket | null {
  if (!ticket) {
    return null
  }
  const open = openTickets.get(ticket)
  openTickets.delete(ticket)
  return open ?? null
}

const shortBranch = (branch: string | null | undefined) =>
  (branch ?? '').trim().replace(/^refs\/heads\//u, '')

/** BAD-1689: the ticket was issued for this workspace: its repo and its branch. */
function ticketNamesWorkspace(
  ticket: OpenTicket,
  workspace: { repoId?: string | null; branch?: string | null }
): boolean {
  const repoId = workspace.repoId?.trim()
  const branch = shortBranch(workspace.branch)
  return (
    Boolean(repoId) &&
    ticket.repo === `id:${repoId}` &&
    branch !== '' &&
    branch === shortBranch(ticket.branch)
  )
}

export type WorktreeMoveBaseRuntime = {
  parts: {
    commands: {
      resolveRuntimeFileTarget(selector: string): Promise<{ executionHostId: ExecutionHostId }>
    }

    host: {
      requireStore(): {
        getWorktreeMetaForHost?(
          worktreeId: string,
          executionHostId: ExecutionHostId
        ): Pick<WorktreeMeta, 'forkCreationBase' | 'orcaCreatedAt'> | undefined
        setWorktreeMeta(target: HostWorktreeTarget, meta: Partial<WorktreeMeta>): unknown
      }
    }
  }
}

export type WorktreeMoveBaseDeps = ReturnType<typeof worktreeMoveBaseDeps>

/** The source's record for the export; null when it has none or cannot be read. */
export async function exportedCreationBase(
  deps: WorktreeMoveBaseDeps | undefined,
  worktreeId: string
): Promise<ForkCreationBase | null> {
  return (await deps?.creationBase(worktreeId).catch(() => null)) ?? null
}

/** The import's result, saying whether the target kept the base the move handed over. */
export async function withCarriedBase<R extends object>(
  result: R,
  workspace: { id: string; repoId?: string | null; branch?: string | null },
  params: { creationBase?: ForkCreationBase; moveTicket?: string },
  deps: WorktreeMoveBaseDeps | undefined
): Promise<R & { creationBase?: 'kept' | 'not-kept' }> {
  // The ticket is used up by any import, so it never outlives the move it was issued for.
  const ticket = takeTicket(params.moveTicket)
  const carried = params.creationBase
  if (!carried) {
    return result
  }
  const kept =
    ticket !== null &&
    ticketNamesWorkspace(ticket, workspace) &&
    (await deps?.keepCarriedBase(workspace.id, carried, ticket.issued).catch(() => false)) === true
  return { ...result, creationBase: kept ? 'kept' : 'not-kept' }
}

export function worktreeMoveBaseDeps(
  runtime: WorktreeMoveBaseRuntime,
  now: () => number = Date.now
): {
  creationBase(worktreeId: string): Promise<ForkCreationBase | null>
  /** `ticketIssuedAt`: when the target issued the move's ticket; the workspace must be newer. */
  keepCarriedBase(
    worktreeId: string,
    base: ForkCreationBase,
    ticketIssuedAt: number
  ): Promise<boolean>
} {
  const metaOf = async (worktreeId: string) => {
    const { executionHostId } = await runtime.parts.commands.resolveRuntimeFileTarget(
      `id:${worktreeId}`
    )
    const store = runtime.parts.host.requireStore()
    return {
      store,
      target: hostWorktreeTarget({ id: worktreeId, hostId: executionHostId }),
      meta: store.getWorktreeMetaForHost?.(worktreeId, executionHostId)
    }
  }
  return {
    creationBase: async (worktreeId) =>
      readForkCreationBase((await metaOf(worktreeId)).meta?.forkCreationBase),
    keepCarriedBase: async (worktreeId, carried, ticketIssuedAt) => {
      const base = readForkCreationBase(carried)
      if (!base) {
        return false
      }
      const { store, target, meta } = await metaOf(worktreeId)
      const created = meta?.orcaCreatedAt
      const at = now()
      const age = typeof created === 'number' ? at - created : Number.NaN
      if (!(age >= 0 && age <= WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS)) {
        return false
      }
      // Created by this move: after its ticket, so never a workspace that was there before it began.
      if (!(typeof created === 'number' && created >= ticketIssuedAt)) {
        return false
      }
      if (at - ticketIssuedAt > WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS) {
        return false
      }
      store.setWorktreeMeta(target, { forkCreationBase: base })
      return true
    }
  }
}
