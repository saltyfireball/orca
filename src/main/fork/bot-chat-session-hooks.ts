// Fork hooks for bot-chat-session.ts, which sits at max-lines (BAD-1640): one namespace import that
// also brings two of upstream's own imports there.
// - BAD-1112: a room member's session takes turns only through the room's framed delivery.
// - Custom ACP agents (FORK.md): which saved agent a custom-acp bot runs.
export { botStartOptions } from '../bots/chats/bot-start-options'
export { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
export { refusingBotRoomMemberSends as roomSafe } from './bot-rooms/bot-room-member-send'
export { forkCustomAcpBotOption } from '#shared/fork/custom-acp-agents/custom-acp-bot'
// - BAD-2193: a background run on Codex starts at the default tier.
export { forkBotChatTier } from './codex-tier/background-codex-tier'
