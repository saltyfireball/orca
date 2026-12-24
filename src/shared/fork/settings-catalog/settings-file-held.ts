// BAD-2102 (FORK.md "Settings from the CLI"): upstream's ~/.orca/settings.json decides the settings it
// lists, and an agent can edit that file. A key `orca settings` writes for no one, or for an agent
// only after a person's yes, is not read from or written to it.
import {
  forkSettingNeedsPerson,
  forkSettingReadOnlyReason,
  isForkSettingSecret
} from './settings-access'

export function forkSettingHeldFromFile(key: string): boolean {
  return (
    forkSettingReadOnlyReason(key) !== null ||
    forkSettingNeedsPerson(key) ||
    isForkSettingSecret(key)
  )
}
