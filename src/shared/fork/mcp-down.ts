// BAD-1877: the MCP servers a chat runs without, as `orca agent wait` and a worker's report name them.

export type ForkMcpDownState = 'failed' | 'needs-auth' | 'starting'
export type ForkMcpDownServer = { name: string; state: ForkMcpDownState }

const WORDS: Record<ForkMcpDownState, string> = {
  failed: 'failed',
  'needs-auth': 'needs a sign-in',
  starting: 'is still starting'
}

/** One sentence naming each server and its state: `MCP servers docs failed, tickets needs a sign-in.` */
export function forkMcpDownSentence(down: readonly ForkMcpDownServer[]): string {
  const parts = down.map(({ name, state }) => `${name} ${WORDS[state] ?? 'is down'}`)
  return `MCP ${down.length === 1 ? 'server' : 'servers'} ${parts.join(', ')}.`
}

/** What the agent lacks while they are down. */
export function forkMcpDownToolsLine(down: readonly ForkMcpDownServer[]): string {
  return down.length === 1
    ? 'The agent works without its tools until it is back.'
    : 'The agent works without their tools until they are back.'
}

/** Reads the field a host adds to a wait result; an older host sends none. */
export function readForkMcpDown(result: unknown): ForkMcpDownServer[] {
  const list =
    typeof result === 'object' && result !== null && 'forkMcpDown' in result
      ? (result as { forkMcpDown?: unknown }).forkMcpDown
      : undefined
  if (!Array.isArray(list)) {
    return []
  }
  return list.filter(
    (entry): entry is ForkMcpDownServer =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as ForkMcpDownServer).name === 'string' &&
      typeof (entry as ForkMcpDownServer).state === 'string'
  )
}

/** `orca agent wait`'s line, then one naming the servers the chat runs without, when the host says. */
export function withForkMcpDownLine(result: unknown, line: string): string {
  const down = readForkMcpDown(result)
  return down.length > 0
    ? `${line}\nThat chat: ${forkMcpDownSentence(down)} ${forkMcpDownToolsLine(down)}`
    : line
}
