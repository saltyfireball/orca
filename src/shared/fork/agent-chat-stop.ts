// `orca agent stop` and `fork.agent.stop` (FORK.md, BAD-1094): stop one chat's running turn by its
// Orca session ID, through the same agentSession.cancel the chat's Stop button sends.
import * as z from 'zod'
import { forkAgentSendCallerFields } from './agent-send-caller'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FORK_AGENT_STOP_METHOD = 'fork.agent.stop'

export const ForkAgentStopParams = lazyZodSchema(() =>
  // BAD-2373: who stops it, so an agent's stop is not read as the person's.
  z.object({ id: z.string().min(1).max(512), ...forkAgentSendCallerFields() })
)
export type ForkAgentStopParams = z.infer<typeof ForkAgentStopParams>

export type ForkAgentStopResult =
  | { stopped: true; sessionId: string }
  | { stopped: false; sessionId: string; reason: 'not-running' }
  | { stopped: false; sessionId?: string; reason: 'not-a-chat' | 'refused'; detail?: string }

export function forkAgentStopText(result: ForkAgentStopResult): string {
  if (result.stopped) {
    return `Stopped the running turn of chat ${result.sessionId}. The chat stays open.`
  }
  switch (result.reason) {
    case 'not-running':
      return `Chat ${result.sessionId} is not running a turn; nothing to stop.`
    case 'not-a-chat':
      return 'That ID names a terminal agent, not a chat. Interrupt it in its terminal with `orca terminal send`.'
    case 'refused':
      return `The chat did not stop${result.detail ? `: ${result.detail}` : '.'}`
  }
}
