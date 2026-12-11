// BAD-1508 (FORK.md "Restart a chat's agent"): `orca agent restart`, the chat menu's Restart agent
// (fork.agent.restart), and the old-code notice's read (fork.agent.programCheck).
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { forkAgentSendCallerFields } from './agent-send-caller'
import { PAIRING_PERSON_REASON_WIRE_MAX_LENGTH } from './pairing-person-ask-text'

export const FORK_AGENT_RESTART_METHOD = 'fork.agent.restart'
export const FORK_AGENT_PROGRAM_CHECK_METHOD = 'fork.agent.programCheck'

/** `id`: an Orca session ID (the CLI) or the chat's own session ID (the chat menu). BAD-1541: the
 *  CLI's caller fields (BAD-1390's), so an agent restarts only its own chat; an older host drops them. */
export const ForkAgentRestartParams = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(512),
    ...forkAgentSendCallerFields(),
    // BAD-1746: the reason the agent gives for another chat's restart; shown, never weighed.
    callerReason: z.string().max(PAIRING_PERSON_REASON_WIRE_MAX_LENGTH).optional()
  })
)
export type ForkAgentRestartParams = z.infer<typeof ForkAgentRestartParams>

export const ForkAgentProgramCheckParams = lazyZodSchema(() =>
  z.object({ sessionId: z.string().min(1).max(512) })
)
export type ForkAgentProgramCheckParams = z.infer<typeof ForkAgentProgramCheckParams>

export type ForkAgentRestartResult =
  | {
      restarted: true
      sessionId: string
      /** False: the agent was not running, so this only started it. */
      wasRunning: boolean
      /** Set when the new agent did not start; the chat starts it at its next message. */
      startFailed?: string
    }
  | {
      restarted: false
      sessionId?: string
      reason: 'not-a-chat' | 'working' | 'unavailable' | 'paused'
      /** BAD-1541: with `paused`, the line naming Pause all and who asked. */
      message?: string
    }

/** Why a running custom agent runs other code than a launch now would. */
export type ForkAgentProgramStale = {
  /** The saved agent's command, arguments, folder or environment changed since launch. */
  commandChanged: boolean
  /** One program file changed since launch (absolute path), when any did. */
  changedFile?: string
}

export type ForkAgentProgramCheckResult = {
  sessionId: string
  /** Null: no agent of this chat runs here, or it runs the code a launch now would. */
  stale: ForkAgentProgramStale | null
}

export function forkAgentRestartText(result: ForkAgentRestartResult): string {
  if (result.restarted) {
    if (result.startFailed) {
      return `Stopped the agent of chat ${result.sessionId}, but the new one did not start: ${result.startFailed}. It starts again at the chat's next message.`
    }
    return result.wasRunning
      ? `Restarted the agent of chat ${result.sessionId}. It carries on the same conversation.`
      : `Chat ${result.sessionId} had no agent running; started one on the same conversation.`
  }
  switch (result.reason) {
    case 'not-a-chat':
      return 'That ID names a terminal agent, not a chat. Restart it in its terminal.'
    case 'working':
      return 'The chat is working, starting or waiting on you, so its agent was left running. Stop the turn or answer it first, then restart.'
    case 'unavailable':
      return 'The chat host is not running on this host yet. Try again in a moment.'
    case 'paused':
      return (
        result.message ??
        "Pause all is on: an agent's restart starts no agent. Nothing was stopped or started."
      )
  }
}

export function forkAgentProgramStaleText(stale: ForkAgentProgramStale): string {
  const parts = [
    stale.commandChanged ? 'its saved command changed' : '',
    stale.changedFile ? `${stale.changedFile} changed` : ''
  ].filter(Boolean)
  return `This chat's agent runs old code: ${parts.join(' and ')} since it started.`
}
