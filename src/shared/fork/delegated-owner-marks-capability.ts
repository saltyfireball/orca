// Fork BAD-1733 (FORK.md "Owner's own devices"): a paired desktop tells a host that advertises this
// which of the phones it relays there its owner marked as theirs on the desktop.
export const FORK_DELEGATED_OWNER_MARKS_RUNTIME_CAPABILITY =
  'fork.devices.delegated-owner-marks.v1' as const
export const FORK_DELEGATED_OWNER_MARKS_METHOD = 'fork.devices.delegatedOwnerMarks'
