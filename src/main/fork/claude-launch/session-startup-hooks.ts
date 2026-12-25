// Fork hook for claude-structured-session-startup.ts, which sits at max-lines: one of its upstream
// imports comes through here with the fork's (BAD-1640).
export { claudeAccountOverrideNotice } from '../../claude/structured/startup/claude-account-override-notice'
export { noteCommandGuardChatInitialized } from '../command-guards/command-guards-chat-registry'
