// BAD-1964: settings only the host itself writes (the server picker, the folder and UNC pickers,
// and the account-switch cooldowns, floors, handled cuts and history its account operations keep).
// A generic settings write drops them on every host: the desktop's `settings:set` handler and the
// headless `orca settings` path both run this list, so an agent on `orca serve` can no longer erase
// a person's account pick by writing a floor or a cooldown. Keep electron out of this file.
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export const FORK_HOST_WRITTEN_SETTING_KEYS = [
  'activeRuntimeEnvironmentId',
  'floatingTerminalTrustedCwds',
  'allowedUncHosts',
  'accountCooldowns',
  'accountFallbackCooldowns',
  'automaticAccountSwitchHandledCuts',
  'automaticAccountSwitchFloors',
  'automaticAccountSwitchHistory'
] as const satisfies readonly (keyof GlobalSettings)[]

/** Removes the host-written keys from a generic settings update, in place. */
export function forkDropHostWrittenSettings(update: Partial<GlobalSettings>): void {
  for (const key of FORK_HOST_WRITTEN_SETTING_KEYS) {
    delete update[key]
  }
}
