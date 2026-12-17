// Worker archive (FORK.md, BAD-1038): worktree ps names the bot a paired machine says started a
// workspace's worker when no bot home is above it. Wraps upstream's lookup in
// runtime-worktree-ps-summaries.ts in one line, as that file sits at max-lines (BAD-1640). The
// listing passes only its orchestration db (workspace-process-listing.ts is at max-lines too, since
// the v1.4.302 merge), and the recorded bots are read here. It also passes on upstream's execution
// host import there, so the file stays within max-lines (v1.4.313 merge).
import { forkRecordedBotsOfWorktrees } from './worker-started-by-bot'

export {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

type BotOwner = { bot?: string; botHome?: true }

/** The fork's fields on upstream's summaries args: the recorded bots, or the db to read them from. */
export type ForkRecordedBotsArgs = {
  /** Workspace id to the bot a paired machine says started its worker. */
  recordedBots?: ReadonlyMap<string, string>
  forkOrchestrationDb?: Parameters<typeof forkRecordedBotsOfWorktrees>[0]
}

export function withRecordedBots<K, W extends { id: string }>(
  lookup: (key: K, worktree: W) => BotOwner,
  args: ForkRecordedBotsArgs & {
    store?: Parameters<typeof forkRecordedBotsOfWorktrees>[1] | null
  }
): (key: K, worktree: W) => BotOwner {
  const recordedBots =
    args.recordedBots ??
    (args.forkOrchestrationDb
      ? forkRecordedBotsOfWorktrees(args.forkOrchestrationDb, args.store ?? undefined)
      : undefined)
  if (!recordedBots?.size) {
    return lookup
  }
  return (key, worktree) => {
    const owner = lookup(key, worktree)
    if (owner.bot) {
      return owner
    }
    const recorded = recordedBots.get(worktree.id)
    return recorded ? { bot: recorded } : owner
  }
}
