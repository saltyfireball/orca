// BAD-1579 (FORK.md "The device file needs a person too"): the names of the files in the app's data
// folder that decide which devices are paired and let in. Shared so the command guards can refuse an
// agent's write of them; device-rows-outside.test.ts checks they match the names the host uses.

/** Upstream's paired devices (DEVICE_REGISTRY_FILENAME). */
export const DEVICE_REGISTRY_FILE = 'orca-devices.json'
/** The fork's record of the rows the app itself wrote there. */
export const DEVICE_ROWS_RECORD_FILE = 'fork-device-rows.json'
/** BAD-1619: the fork's record of the rows the app itself wrote into bot-share-devices.json. */
export const BOT_SHARE_ROWS_RECORD_FILE = 'fork-bot-share-device-rows.json'

/** BAD-1676: the key the records' entries are signed with: sealed by the OS keychain or the host's
 *  key where one seals, else a plain owner-only file. */
export const ROWS_RECORD_SEALED_KEY_FILE = 'fork-device-rows-key.sealed'
export const ROWS_RECORD_PLAIN_KEY_FILE = 'fork-device-rows-key.json'
/** BAD-1713: a copy of a keychain-sealed key under orcad's host key, so orcad on the same data
 *  folder reads the key the Electron runtime sealed. */
export const ROWS_RECORD_HOST_SEALED_KEY_FILE = 'fork-device-rows-key.host.sealed'
/** BAD-1724: orcad's mark that it serves this data folder, so the copy above is kept for it. */
export const ROWS_RECORD_ORCAD_SERVES_FILE = 'fork-device-rows-key.orcad-serves'

/** BAD-1728: each record's keyed copy, which no build before it rewrites (keyedCopyPath). */
export const DEVICE_ROWS_KEYED_COPY_FILE = 'fork-device-rows.keyed.json'
export const BOT_SHARE_ROWS_KEYED_COPY_FILE = 'fork-bot-share-device-rows.keyed.json'

/** BAD-2374: when each paired device was last used, and which lost their access unused. */
export const UNUSED_DEVICES_FILE = 'fork-unused-devices.json'

export const PAIRING_FILES = [
  DEVICE_REGISTRY_FILE,
  // Upstream: the host's E2EE key pair, and the phones a bot was shared with.
  'orca-e2ee-keypair.json',
  'bot-share-devices.json',
  // The fork's device approval (SLRM-2271), the owner's own devices (BAD-1150), and the record.
  'fork-device-approvals.json',
  'fork-owner-devices.json',
  UNUSED_DEVICES_FILE,
  DEVICE_ROWS_RECORD_FILE,
  BOT_SHARE_ROWS_RECORD_FILE,
  DEVICE_ROWS_KEYED_COPY_FILE,
  BOT_SHARE_ROWS_KEYED_COPY_FILE,
  ROWS_RECORD_SEALED_KEY_FILE,
  ROWS_RECORD_HOST_SEALED_KEY_FILE,
  ROWS_RECORD_ORCAD_SERVES_FILE,
  ROWS_RECORD_PLAIN_KEY_FILE
] as const
