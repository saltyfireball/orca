// FORK.md "MCP profiles" (BAD-1377): a chat's MCP profile also narrows the host's MCP list (the
// servers a person adds on Orca's MCP servers page), which every chat gets once upstream turned the
// list on. A host server stays only when the profile keeps its name ("none" keeps none); a bot's
// own tools are Orca's and always stay. Each agent's hook narrows the list before it is delivered,
// so the chat's `/mcp` tray, its relay grant and its launch all see the same set.
import type { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import {
  FORK_MCP_PROFILE_ALL,
  selectForkMcpServers,
  type ForkMcpLastLaunch
} from '../../../shared/fork/mcp-profiles'
import { forkMcpConfig } from './mcp-profiles-service'

export type ForkMcpHostNarrowed = {
  tools: SessionMcpTools
  /** The host list's servers the profile keeps. */
  kept: string[]
  /** The host list's servers the profile leaves out. */
  dropped: string[]
}

/** `tools` without the host list's servers `profile` leaves out; a bot's own servers stay. */
export function forkMcpNarrowHostList(
  profile: string,
  tools: SessionMcpTools
): ForkMcpHostNarrowed {
  const host = [...tools.hostNames]
  if (profile === FORK_MCP_PROFILE_ALL || host.length === 0) {
    return { tools, kept: host, dropped: [] }
  }
  const kept = selectForkMcpServers(forkMcpConfig(), profile, host)
  const dropped = host.filter((name) => !kept.includes(name))
  return { tools: tools.beside(dropped).tools, kept, dropped }
}

/** What a start that applied a profile records: its own kept servers and the host list's, and
 *  the host servers left out, which the chat's strip names. */
export function forkMcpHostRecord(
  own: readonly string[],
  host: Pick<ForkMcpHostNarrowed, 'kept' | 'dropped'> | undefined
): Pick<ForkMcpLastLaunch, 'servers' | 'hostDropped'> {
  if (!host) {
    return { servers: [...own] }
  }
  return {
    servers: [...new Set([...own, ...host.kept])],
    ...(host.dropped.length > 0 ? { hostDropped: [...host.dropped] } : {})
  }
}
