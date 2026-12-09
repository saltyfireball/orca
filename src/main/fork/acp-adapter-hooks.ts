// Fork hooks for AcpStructuredSessionAdapter (FORK.md "Custom ACP agents", BAD-1146, BAD-1152). That
// upstream file sits at max-lines, so its mail notice import comes through here with the hook: one
// import line, no added lines (BAD-1640).
export { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
export { forkCustomAcpInput } from './custom-acp-agents/custom-acp-turn-author'
