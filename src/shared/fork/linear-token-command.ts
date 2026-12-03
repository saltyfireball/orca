// Linear from a token command (BAD-1387, FORK.md "Linear on a host without Orca Cloud"): a host
// with no saved Linear key or login runs this command for a Linear API key, kept in memory only.
// Self-contained so the renderer and the main process share it.

export type ForkLinearTokenCommandSettings = {
  /** Fork (BAD-1387): a command whose output is a Linear API key, used when this host has no saved Linear connection; unset is none. Set it in the Settings screen. */
  forkLinearTokenCommand?: string
}

export const FORK_LINEAR_TOKEN_COMMAND_KEY = 'forkLinearTokenCommand'

const MAX_COMMAND_CHARS = 2000

/** The saved command, trimmed; null when unset, blank or too long to be one. */
export function forkLinearTokenCommand(settings: unknown): string | null {
  const value: unknown =
    typeof settings === 'object' && settings !== null
      ? Reflect.get(settings, FORK_LINEAR_TOKEN_COMMAND_KEY)
      : undefined
  if (typeof value !== 'string') {
    return null
  }
  const command = value.trim()
  return command && command.length <= MAX_COMMAND_CHARS ? command : null
}
