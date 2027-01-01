// SLRM-2271, BAD-1375 (FORK.md "Device approval"): the `orca devices` command keys, kept out of
// fork-handler-groups.ts so that manifest stays under its line budget.
export const FORK_DEVICE_APPROVAL_KEYS = [
  'devices list',
  'devices approve',
  'devices deny',
  'devices revoke',
  'devices keep',
  'devices bot-homes',
  'devices reset-bot-homes'
]
