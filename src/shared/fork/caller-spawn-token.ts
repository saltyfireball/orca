// BAD-1132 (FORK.md "A chat is named only from its own process"): the orca CLI sends the spawn token
// its chat's process was started with, so a background command no longer below that process still
// says which chat it came from. The host only ever refuses on it; it never proves a caller.
import {
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV
} from '../agent-session/lifecycle/launch/agent-session-caller-env'

const MAX_TOKEN_LENGTH = 512

/** None from a tool process several chats share: its spawn token is whichever chat started it. */
export function forkCallerSpawnTokenOf(
  env: Readonly<Record<string, string | undefined>>
): string | undefined {
  if (env[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV]?.trim()) {
    return undefined
  }
  return env[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]?.trim() || undefined
}

/** The token a socket request carries (untrusted wire input), or null. */
export function forkCallerSpawnTokenIn(request: object): string | null {
  const value = 'callerSpawnToken' in request ? request.callerSpawnToken : undefined
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN_LENGTH
    ? value
    : null
}
