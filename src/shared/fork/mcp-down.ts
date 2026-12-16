// BAD-1877: the MCP servers a chat runs without, as `orca agent wait` and a worker's report name them.

export type ForkMcpDownState = 'failed' | 'needs-auth' | 'starting'
export type ForkMcpDownServer = { name: string; state: ForkMcpDownState }

// What each state says of one server, and of several.
const WORDS: Record<ForkMcpDownState, [string, string]> = {
  failed: ['failed', 'failed'],
  'needs-auth': ['needs a sign-in', 'need a sign-in'],
  starting: ['is still starting', 'are still starting']
}
const ORDER: readonly ForkMcpDownState[] = ['failed', 'needs-auth', 'starting']

/** `a`, `a and b`, `a, b and c`. */
export function forkMcpNameList(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** One sentence naming each server by its state, the servers of one state together:
 *  `MCP servers docs and tickets failed, and builds is still starting.` */
export function forkMcpDownSentence(down: readonly ForkMcpDownServer[]): string {
  const groups = ORDER.map((state) => ({
    state,
    names: down.filter((server) => server.state === state).map((server) => server.name)
  }))
  const unknown = down.filter((server) => !ORDER.includes(server.state)).map((s) => s.name)
  const clauses = groups
    .filter((group) => group.names.length > 0)
    .map(({ state, names }) => ({ names, words: WORDS[state][names.length === 1 ? 0 : 1] }))
  if (unknown.length > 0) {
    clauses.push({ names: unknown, words: unknown.length === 1 ? 'is down' : 'are down' })
  }
  const said = clauses.map(({ names, words }) => `${forkMcpNameList(names)} ${words}`)
  const body =
    said.length <= 1 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')}, and ${said.at(-1)}`
  // "server" or "servers" agrees with the first clause, which the sentence reads it with.
  return `MCP ${(clauses[0]?.names.length ?? 0) === 1 ? 'server' : 'servers'} ${body}.`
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
