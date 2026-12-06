// The chat commands the worker cleanup handler group also serves: BAD-848's `agent close`,
// BAD-1094's `agent stop` and BAD-1508's `agent restart`. Kept apart so the group manifest stays
// under its line budget without loading the handlers.
export const FORK_AGENT_CHAT_KEYS = ['agent close', 'agent stop', 'agent restart'] as const
