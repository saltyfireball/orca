// BAD-1192 (FORK.md "Claude launches drop the shell's auth"): the names a Claude launch's auth
// rides in, shared by main's launch env and the pane shell functions.

/** Every variable Claude Code signs in from. */
export const CLAUDE_INHERITED_AUTH_ENV_VARS: readonly string[] = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_AWS_API_KEY'
]

/** Send Claude somewhere other than Anthropic's API; its auth then belongs to that endpoint. */
export const CLAUDE_ENDPOINT_ENV_VARS: readonly string[] = [
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
]

/**
 * Set on a pane Orca starts with Claude: the one auth variable its account sets, or `none`. The
 * pane's `claude` function reads it after the user's startup files ran, drops every other auth
 * variable those exported, and clears it, so a `claude` typed later in that shell is the user's.
 */
export const CLAUDE_PANE_LAUNCH_AUTH_ENV = 'ORCA_CLAUDE_LAUNCH_AUTH'
/** The account's value for that variable, which a startup file may have overwritten since. */
export const CLAUDE_PANE_LAUNCH_AUTH_VALUE_ENV = 'ORCA_CLAUDE_LAUNCH_AUTH_VALUE'
export const CLAUDE_PANE_LAUNCH_AUTH_NONE = 'none'
