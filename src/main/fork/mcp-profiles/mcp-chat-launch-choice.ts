// FORK.md "MCP profiles": the profile a chat's start uses, for every agent that takes one (Claude,
// Codex, ACP agents that load only Orca's servers), and the record of what that start ran with.
import {
  forkMcpProfilesInUse,
  resolveForkMcpProfile,
  type ForkMcpLastLaunch,
  type ForkMcpProfileChoice
} from '../../../shared/fork/mcp-profiles'
import {
  chatFolders,
  forkMcpConfig,
  forkMcpLoadedState,
  forkMcpServiceState
} from './mcp-profiles-service'

export type ForkMcpChatLaunchChoice = {
  choice: ForkMcpProfileChoice
  /** The profile was named for this chat (at its start, from its coordinator, or on the chat),
   *  not taken from a default: a start that cannot honour it is refused, never run wider. */
  named: boolean
  /** Notes what this start ran with, for the chat's MCP profile strip. */
  record: (last: Omit<ForkMcpLastLaunch, 'at' | 'profile'>) => void
  launchFolder: string
}

/** Null when profiles are not loaded or nothing would change what the chat loads. */
export async function forkMcpChatLaunchChoice(
  sessionId: string,
  provider: string,
  cwd: string,
  now: () => number = Date.now
): Promise<ForkMcpChatLaunchChoice | null> {
  const state = await forkMcpLoadedState()
  if (!state) {
    return null
  }
  const config = forkMcpConfig()
  const saved = state.store.get(sessionId)
  if (!forkMcpProfilesInUse(config) && !saved?.chosen) {
    return null
  }
  const choice = resolveForkMcpProfile(config, {
    chosen: saved?.chosen ?? null,
    kind: saved?.kind ?? 'interactive',
    folders: await chatFolders(cwd)
  })
  return {
    choice,
    named: choice.source === 'chat',
    launchFolder: state.launchFolder,
    record: (last) => forkMcpRecordLaunch(sessionId, provider, choice.profile, last, now)
  }
}

/** Notes what a chat's start ran with; nothing on a host without MCP profiles. */
export function forkMcpRecordLaunch(
  sessionId: string,
  provider: string,
  profile: string,
  last: Omit<ForkMcpLastLaunch, 'at' | 'profile'>,
  now: () => number = Date.now
): void {
  forkMcpServiceState()?.store.update(sessionId, (current) => ({
    ...current,
    provider,
    last: { at: now(), profile, ...last }
  }))
}

/**
 * A start that cannot narrow to `profile`: a named one is refused with the reason; one taken from a
 * default runs as stock, and the chat's strip says why.
 */
export function forkMcpCannotApply(
  launch: { sessionId: string; profile: string; named: boolean },
  provider: string,
  why: string
): void {
  if (launch.named) {
    throw new Error(
      `MCP profile "${launch.profile}" cannot apply to this ${provider} chat: ${why}. Choose "all" on the chat, or start it without the MCP profile. This start was refused.`
    )
  }
  forkMcpRecordLaunch(launch.sessionId, provider, launch.profile, {
    applied: false,
    skipped: `${why[0]!.toUpperCase()}${why.slice(1)}.`,
    servers: []
  })
}
