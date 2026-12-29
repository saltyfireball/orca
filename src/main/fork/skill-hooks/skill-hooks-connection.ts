// BAD-2146: a chat's Claude connection, told apart: an agent kept over a restart still has its
// skills' hooks, a new process that resumed the conversation does not.
import { claudeChatConnectionOpener } from '../../claude/relay/claude-kept-agent-connection'
import type { ClaudeAcquisitionLaunch } from '../../claude/structured/launch/claude-structured-acquisition-launch'

type Opener = typeof claudeChatConnectionOpener

export function forkChatConnectionOpener(
  sessionId: string,
  open: Parameters<Opener>[1],
  launch: ClaudeAcquisitionLaunch
): ReturnType<Opener> {
  const openChat = claudeChatConnectionOpener(sessionId, open, launch)
  return async (...args) => {
    const connection = await openChat(...args)
    const resumed = launch.options.resume
    if (resumed && !('kept' in connection)) {
      void import('./skill-hooks-off')
        .then(({ forkNoteSkillHooksOff }) => forkNoteSkillHooksOff(sessionId, resumed, launch))
        .catch((error: unknown) =>
          console.warn('[fork-skill-hooks] could not say that skill hooks are off', error)
        )
    }
    return connection
  }
}
