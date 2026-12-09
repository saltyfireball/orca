// Fork hooks for acquireClaudeSession (FORK.md "Command guards"). That upstream file sits at
// max-lines, so its relay opener import comes through here with the hook: one import line, no
// added lines (BAD-1640).
export { claudeChatConnectionOpener } from '../claude/relay/claude-kept-agent-connection'
export { forkChatGuardOptions } from './command-guards/command-guards-native-chat'
