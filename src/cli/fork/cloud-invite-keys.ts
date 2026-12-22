// BAD-1957: `orca cloud invite` rides in the account group (fork-handler-groups.ts line budget).
export const FORK_CLOUD_INVITE_KEYS = [
  'cloud invite add',
  'cloud invite list',
  'cloud invite revoke',
  // BAD-2048: an owner drops an install's claim.
  'cloud release-install'
]
