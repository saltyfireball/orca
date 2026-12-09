// BAD-1579 (FORK.md "The device file needs a person too"): the names of the files in the app's data
// folder that decide which devices are paired and let in. Shared so the command guards can refuse an
// agent's write of them; device-rows-outside.test.ts checks they match the names the host uses.

/** Upstream's paired devices (DEVICE_REGISTRY_FILENAME). */
export const DEVICE_REGISTRY_FILE = 'orca-devices.json'
/** The fork's record of the rows the app itself wrote there. */
export const DEVICE_ROWS_RECORD_FILE = 'fork-device-rows.json'
/** BAD-1619: the fork's record of the rows the app itself wrote into bot-share-devices.json. */
export const BOT_SHARE_ROWS_RECORD_FILE = 'fork-bot-share-device-rows.json'

export const PAIRING_FILES = [
  DEVICE_REGISTRY_FILE,
  // Upstream: the host's E2EE key pair, and the phones a bot was shared with.
  'orca-e2ee-keypair.json',
  'bot-share-devices.json',
  // The fork's device approval (SLRM-2271), the owner's own devices (BAD-1150), and the record.
  'fork-device-approvals.json',
  'fork-owner-devices.json',
  DEVICE_ROWS_RECORD_FILE,
  BOT_SHARE_ROWS_RECORD_FILE
] as const
