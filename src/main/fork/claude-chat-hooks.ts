// Fork hooks for acquireClaudeSession (FORK.md "Command guards"). That upstream file sits at
// max-lines, so its relay opener import comes through here with the hook: one import line, no
// added lines (BAD-1640).
import type { ClaudeAcquisitionLaunch } from '../claude/structured/launch/claude-structured-acquisition-launch'
import { allowedClaudeLaunchOptions } from '../claude/structured/launch/claude-structured-permission-options'
import { forkChatGuardOptions } from './command-guards/command-guards-native-chat'

// BAD-2146: upstream's opener, which also says when a resumed chat's skill hooks are off.
export { forkChatConnectionOpener as claudeChatConnectionOpener } from './skill-hooks/skill-hooks-connection'

/** The options a chat launches with: upstream's allowed ones, then the command guards. */
export function forkChatLaunchOptions(
  launch: Pick<ClaudeAcquisitionLaunch, 'options' | 'cwd'>,
  sessionId: string
) {
  return forkChatGuardOptions(allowedClaudeLaunchOptions(launch.options), sessionId, launch.cwd)
}
