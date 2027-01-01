/** Codes of the fork's own refusals that reach a caller as themselves; any other arrives as
 *  `runtime_error` (BAD-2272). fork-rpc-error-codes.test.ts finds one that is missing here. */
export const FORK_RPC_ERROR_CODES = [
  // Its data holds the lines a person is asked about (BAD-2264).
  'agent_skill_holds_key',
  'command_guard_refused',
  'fork_bot_homes_refused',
  'github_source_timeout',
  'owner_required',
  'pairing_needs_person',
  'paused_by_pause_all',
  'reply_no_route',
  'run_spend_cap_reached'
] as const
