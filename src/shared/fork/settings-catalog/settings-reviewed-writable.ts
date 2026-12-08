// BAD-1582 (FORK.md "Every setting is classified"): every settings key an agent's `orca settings`
// may write alone, by group, with the reason it widens nothing an agent may do or spend. With
// NEEDS_PERSON and the read-only lists in settings-access.ts this classifies the whole catalog:
// settings-access.test.ts fails for a key in none of them or in two, so a new key from a fork card
// or an upstream merge is classified before it ships.
import type { GlobalSettings } from '../../settings/global-settings-types'
import { FORK_REVIEWED_APP } from './settings-reviewed-writable-app'
import { FORK_REVIEWED_FORK } from './settings-reviewed-writable-fork'
import { FORK_REVIEWED_LOOK } from './settings-reviewed-writable-look'

export type ReviewedGroup = { reason: string; keys: (keyof GlobalSettings)[] }

export const FORK_SETTINGS_REVIEWED_WRITABLE: readonly ReviewedGroup[] = [
  ...FORK_REVIEWED_FORK,
  ...FORK_REVIEWED_LOOK,
  ...FORK_REVIEWED_APP
]
