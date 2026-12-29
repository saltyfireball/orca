// Command guards (FORK.md, BAD-892): a bot's own worktree removal wired to the running host. The
// host seam is read from the runtime the guards start with; without it the removal stays blocked.
import type { CommandGuardAuditEntry } from '../../../shared/fork/command-guards'
import type { OwnWorktreeRemovalRequest } from '../../../shared/fork/command-guards-rules'
import {
  judgeOwnWorktreeRemoval,
  type OwnRemovalCaller,
  type OwnRemovalHost,
  type OwnRemovalPsRow
} from './command-guards-own-removal'
import { forkOwnRemovalWorkerFacts } from './command-guards-own-worker-slot'

/** What a bot's own removal reads; the runtime has all three, and a bare store has none. */
export type OwnRemovalRuntimeSeam = {
  parts: {
    catalog?: {
      showManagedWorktree: (selector: string) => Promise<{
        id: string
        path: string
        branch: string
        isMainWorktree: boolean
      }>
    }
    overview?: {
      getWorktreePs: (
        limit?: number,
        sourceDefaultsSupported?: boolean,
        includeAgentWait?: boolean,
        worktreeId?: string
      ) => Promise<{ worktrees: readonly OwnRemovalPsRow[] }>
    }
    bots?: {
      // Structural, not BotChatTreeIndex: importing that type pulls src/main/bots into the CLI project (BAD-899).
      botChatTreeIndex?: {
        botOfPane: (paneKey: string) => string | null
        botOfSession: (sessionId: string) => string | null
        botOfWorktree: (worktreeId: string) => string | null
      } | null
    }
  }
}

type SeamOwner = OwnRemovalRuntimeSeam & {
  parts: {
    host: {
      requireStore: () => { getBots?: () => readonly { id: string; name: string }[] }
    }
  }
}

const PS_LIMIT = 10_000

function ownRemovalHost(live: SeamOwner): OwnRemovalHost | null {
  const catalog = live.parts.catalog
  const overview = live.parts.overview
  const store = live.parts.host.requireStore()
  if (!catalog || !overview || !store.getBots) {
    return null
  }
  const getBots = store.getBots.bind(store)
  return {
    bots: () => getBots(),
    botIdOfPane: (paneKey) => live.parts.bots?.botChatTreeIndex?.botOfPane(paneKey) ?? null,
    botIdOfSession: (sessionId) =>
      live.parts.bots?.botChatTreeIndex?.botOfSession(sessionId) ?? null,
    botIdOfWorktree: (worktreeId) =>
      live.parts.bots?.botChatTreeIndex?.botOfWorktree(worktreeId) ?? null,
    resolveWorktree: (selector) => catalog.showManagedWorktree(selector),
    psRows: async (worktreeId) =>
      (await overview.getWorktreePs(PS_LIMIT, true, false, worktreeId)).worktrees,
    workerFacts: forkOwnRemovalWorkerFacts()
  }
}

export type OwnRemovalAnswer =
  /** Allowed: the audit entry to record. */
  | { allowed: true; audit: Pick<CommandGuardAuditEntry, 'reason' | 'outcome' | 'removal'> }
  /** Refused: the failed condition, to add to the refusal text. */
  | { allowed: false; why: string }
  /** The host cannot judge it: refuse as the rule always did. */
  | null

export async function answerOwnRemoval(
  live: SeamOwner | null,
  caller: OwnRemovalCaller,
  request: OwnWorktreeRemovalRequest,
  protectedBranches: readonly string[]
): Promise<OwnRemovalAnswer> {
  const host = live ? ownRemovalHost(live) : null
  if (!host) {
    return null
  }
  const { decision, workspace, branchDeleted } = await judgeOwnWorktreeRemoval(
    host,
    caller,
    request,
    protectedBranches
  )
  return decision.allowed
    ? {
        allowed: true,
        audit: {
          reason: decision.reason,
          outcome: 'allowed',
          removal: {
            bot: decision.bot,
            workspace: workspace?.id ?? '',
            branch: workspace?.branch ?? '',
            branchDeleted
          }
        }
      }
    : {
        allowed: false,
        why: `Not allowed for a bot's own workspace (${decision.failed}): ${decision.reason}`
      }
}
