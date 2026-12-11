// BAD-1688, BAD-1737 (FORK.md "Workspace move"): a move's export holds every agent of the
// workspace while it reads the checkout. The chats' turns stop first (carried or not), and the
// export refuses whenever a chat or a terminal agent there is mid-turn, so no turn can start a merge
// or write a file between the checks and the patch.

export type WorktreeMoveHold = {
  /** Every chat of the workspace, carried or not, read fresh each time. */
  chats(worktreeId: string): readonly { sessionId: string; name: string }[]
  busy(sessionId: string): boolean
  stopTurn(sessionId: string): Promise<boolean>
  sleep(ms: number): Promise<void>
  /** Agents working in the workspace's terminals, by name. */
  terminalAgents(worktreeId: string): readonly { name: string }[]
}

const STOP_WAIT_MS = 15_000
const STOP_POLL_MS = 250

/** Stops the running turns among these chats and waits until they wind down; returns the stopped ones. */
export async function stopWorktreeMoveTurns(
  hold: WorktreeMoveHold,
  sessionIds: readonly string[]
): Promise<string[]> {
  const busy = sessionIds.filter((id) => hold.busy(id))
  for (const id of busy) {
    if (!(await hold.stopTurn(id))) {
      throw new Error(`The host would not stop the running turn of ${id}.`)
    }
  }
  for (let waited = 0; busy.some((id) => hold.busy(id)); waited += STOP_POLL_MS) {
    if (waited >= STOP_WAIT_MS) {
      throw new Error('A stopped turn is still winding down. Try again in a moment.')
    }
    await hold.sleep(STOP_POLL_MS)
  }
  return busy
}

/** Refuses while any chat of the workspace, or an agent in one of its terminals, is mid-turn. */
export function refuseWorktreeMoveWorkingAgents(hold: WorktreeMoveHold, worktreeId: string): void {
  const busy = hold.chats(worktreeId).filter((chat) => hold.busy(chat.sessionId))
  if (busy.length > 0) {
    throw new Error(`A chat is mid-turn: ${busy.map((chat) => chat.name).join(', ')}.`)
  }
  const agents = hold.terminalAgents(worktreeId)
  if (agents.length > 0) {
    const names = agents.map((agent) => agent.name).join(', ')
    throw new Error(
      `An agent in a terminal of the workspace is mid-turn: ${names}. Wait for it to finish, then move again.`
    )
  }
}
