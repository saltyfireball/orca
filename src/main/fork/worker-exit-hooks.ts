// Fork hooks for escalateChatWorkerError (FORK.md "Worker retry", BAD-1226). That upstream file sits
// at max-lines, so its session id import comes through here with the hook: one import line, no
// added lines (BAD-1640).
export { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

/** An agent that could not restart is gone, not closed; worker retry reads the exit kind. */
export const FORK_AGENT_EXITED = { reason: 'exited', exitKind: 'agent_exited' } as const
