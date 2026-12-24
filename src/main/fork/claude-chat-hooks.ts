// Fork hooks for acquireClaudeSession (FORK.md "Command guards"). That upstream file sits at
// max-lines, so its relay opener import comes through here with the hook: one import line, no
// added lines (BAD-1640).
import type { ClaudeAcquisitionLaunch } from '../claude/structured/launch/claude-structured-acquisition-launch'
import { allowedClaudeLaunchOptions } from '../claude/structured/launch/claude-structured-permission-options'
import { forkChatGuardOptions } from './command-guards/command-guards-native-chat'

export { claudeChatConnectionOpener } from '../claude/relay/claude-kept-agent-connection'

/** The options a chat launches with: upstream's allowed ones, then the command guards. */
export function forkChatLaunchOptions(
  launch: Pick<ClaudeAcquisitionLaunch, 'options' | 'cwd'>,
  sessionId: string
) {
  return forkChatGuardOptions(allowedClaudeLaunchOptions(launch.options), sessionId, launch.cwd)
}
