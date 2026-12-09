// Linear from a token command (BAD-1387 follow-up, FORK.md "Linear on a host without Orca Cloud"):
// the wire of the two methods the Settings card uses to read and set forkLinearTokenCommand on a
// paired server. Writes are taken only from a paired window, never from the `orca` CLI (this host's
// own or a paired computer's); `orca settings` refuses the key as runs-command.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FORK_LINEAR_TOKEN_COMMAND_STATUS_METHOD = 'fork.linearTokenCommand.status'
export const FORK_LINEAR_TOKEN_COMMAND_SET_METHOD = 'fork.linearTokenCommand.set'

/** Longer than forkLinearTokenCommand() reads as a command; the host would ignore it. */
export const FORK_LINEAR_TOKEN_COMMAND_MAX_CHARS = 2000

export const ForkLinearTokenCommandSetParams = lazyZodSchema(() =>
  z.object({ command: z.string().max(FORK_LINEAR_TOKEN_COMMAND_MAX_CHARS) }).strict()
)

/**
 * How this host reaches Linear now. `command`: through the command's key. `saved`: a saved key or
 * login, which wins over the command. `failing`: a command is set but gave no key Linear accepts.
 * `off`: no command and no saved connection.
 */
export type ForkLinearTokenCommandLinear = 'command' | 'saved' | 'failing' | 'off'

export type ForkLinearTokenCommandStatus = {
  /** The saved command as stored; empty is off. */
  command: string
  linear: ForkLinearTokenCommandLinear
  /** The connected user and organization, when Linear is connected. */
  viewer?: { name: string; organization: string }
}

export const FORK_LINEAR_TOKEN_COMMAND_LOCAL_CLI_REFUSAL =
  'forkLinearTokenCommand runs a command on this host, so it is set only in the Settings screen (Settings > Blackfish > Remote servers > Linear from a command), not by the `orca` CLI or its agents, on this host or over a pairing.'
