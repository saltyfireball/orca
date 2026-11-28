// BAD-906 (FORK.md): the flags `orca account add` takes for a token account.
export const FORK_CLAUDE_TOKEN_ACCOUNT_ADD_FLAGS = [
  'token-kind',
  'token-command',
  'select'
] as const

export const FORK_CLAUDE_TOKEN_ACCOUNT_ADD_USAGE =
  'orca account add --agent claude --label <name> --token-kind oauth-token|api-key --token-command <command> [--select] [--json]'

export const FORK_CLAUDE_TOKEN_ACCOUNT_ADD_NOTES = [
  'A token account signs in from a long-lived subscription token (`claude setup-token`, kind oauth-token) or an Anthropic API key (kind api-key) instead of a browser login. --token-command is a shell command that prints the value, for example `secret get CLAUDE_OAUTH_TOKEN_A`; Orca runs it at every launch and saves only the command, never the value.',
  "The command must answer when the account is added, or nothing is added. `orca account list` shows each token account's kind and whether its command answered; a failing command is named plainly and its output is never shown.",
  '--select makes it the account new Claude launches on this host use. With --environment or --pairing-code the account is added on that host.'
]
