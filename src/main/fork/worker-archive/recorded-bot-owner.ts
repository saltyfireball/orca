// Worker archive (FORK.md, BAD-1038): worktree ps names the bot a paired machine says started a
// workspace's worker when no bot home is above it. Wraps upstream's lookup in
// runtime-worktree-ps-summaries.ts in one line, as that file sits at max-lines (BAD-1640).
type BotOwner = { bot?: string; botHome?: true }

export function withRecordedBots<K, W extends { id: string }>(
  lookup: (key: K, worktree: W) => BotOwner,
  args: { recordedBots?: ReadonlyMap<string, string> }
): (key: K, worktree: W) => BotOwner {
  const recordedBots = args.recordedBots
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
