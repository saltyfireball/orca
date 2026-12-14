// Fork hooks for AcpStructuredSessionAdapter (FORK.md "Custom ACP agents", BAD-1146, BAD-1152). That
// upstream file sits at max-lines, so its mail notice import comes through here with the hook: one
// import line, no added lines (BAD-1640).
export { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
export { forkCustomAcpInput as forkAcpInput } from './custom-acp-agents/custom-acp-turn-author'

/** The turn's model guard with a custom agent's `_meta` (its turn author) added (v1.4.310 merge). */
export function forkAcpMeta<T extends object>(
  input: { forkCustomAcpMeta?: Record<string, unknown> },
  guard: T
): T | (T & { meta: Record<string, unknown> }) {
  return input.forkCustomAcpMeta ? { ...guard, meta: input.forkCustomAcpMeta } : guard
}
