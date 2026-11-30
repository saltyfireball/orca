// BAD-1121 (FORK.md "Agent read place"): where an agent `orca agent read` read ran, as Orca knows
// it. Each field is null when unknown, never guessed.
export type ForkAgentReadPlace = {
  /** The agent's worktree or workspace id; `path` is its folder on this computer, when known. */
  workspace: { id: string; path: string | null } | null
  /** The chat's working folder on this computer: its pinned launch folder, else its workspace's. */
  cwd: string | null
  /** The bot whose Home this is, or whose room member session this is. */
  bot: { id: string; name: string | null } | null
}

/** BAD-1126: the last turn this host's agent event feed saw the agent end (finish or error); null
 *  when it saw none in the last 7 days. `number` is null: Orca keeps no turn count. */
export type ForkAgentReadLastTurn = {
  lastTurn: { id: string; number: number | null; endedAt: number } | null
}
