// The owner's deputy (BAD-1505): its RPC method names, kept apart so the CLI's request envelope reads
// them without loading the deputy's schemas.
export const FORK_DEPUTY_STATUS_METHOD = 'fork.deputy.status'
export const FORK_DEPUTY_LOG_METHOD = 'fork.deputy.log'
export const FORK_DEPUTY_ACT_METHOD = 'fork.deputy.act'

/** Methods whose calling chat the host verifies, so it can tell the deputy's own chat. */
export const FORK_DEPUTY_SESSION_METHODS = [FORK_DEPUTY_STATUS_METHOD, FORK_DEPUTY_ACT_METHOD]
