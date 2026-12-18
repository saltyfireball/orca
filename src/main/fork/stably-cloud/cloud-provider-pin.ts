// Fork (BAD-1956, FORK.md "Blackfish Cloud is the default provider"): builds that carry Blackfish
// Cloud's domain default an unset forkCloudProvider to blackfish. An install or server that was
// already signed in to Orca's cloud under the old default (unset meant orca) keeps Orca: on its
// first start of such a build the choice is written down, orca when a profile holds an account
// session, else blackfish, so a later Blackfish sign-in is never mistaken for an Orca one.
import { existsSync, readdirSync } from 'node:fs'
import {
  forkCloudProviderBuildDefault,
  isForkCloudProvider,
  type ForkCloudProvider
} from '../../../shared/fork/stably-cloud'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  getOrcaProfilesDirectory,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'
import { getOrcaCloudSessionPath } from '../../orca-profiles/cloud-session/profile-cloud-session-store'

export type ForkCloudProviderPinStore = {
  getSettings: () => unknown
  updateSettings: (updates: Partial<GlobalSettings>) => unknown
}

/** True when some profile under userData holds a cloud account session (signed in). */
export function hasStoredCloudAccountSession(userDataPath: string): boolean {
  let profileIds: string[]
  try {
    profileIds = readdirSync(getOrcaProfilesDirectory(userDataPath))
  } catch {
    return false
  }
  return profileIds.some((profileId) =>
    existsSync(getOrcaCloudSessionPath(profileId, userDataPath))
  )
}

/**
 * Writes the provider down once, when the build defaults to blackfish and the setting (and the
 * older forkStablyCloudEnabled) is unset: orca with an account session on disk, else blackfish.
 * Returns what it wrote, or null when it wrote nothing.
 */
export function pinForkCloudProviderAtStart(
  store: ForkCloudProviderPinStore,
  userDataPath: string,
  buildDefault: ForkCloudProvider = forkCloudProviderBuildDefault()
): ForkCloudProvider | null {
  if (buildDefault !== 'blackfish') {
    return null
  }
  const settings = store.getSettings() as Partial<GlobalSettings> | undefined
  if (
    isForkCloudProvider(settings?.forkCloudProvider) ||
    typeof settings?.forkStablyCloudEnabled === 'boolean'
  ) {
    return null
  }
  const provider: ForkCloudProvider = hasStoredCloudAccountSession(userDataPath)
    ? 'orca'
    : 'blackfish'
  store.updateSettings({ forkCloudProvider: provider })
  return provider
}

/** The start-up call: never stops a start (a failed pin leaves the setting unset, as before). */
export function pinForkCloudProviderOnStart(store: ForkCloudProviderPinStore): void {
  try {
    const pinned = pinForkCloudProviderAtStart(store, getProfileUserDataPath())
    if (pinned) {
      console.log(
        `[fork-cloud] Cloud provider set to ${pinned} on first start with the new default`
      )
    }
  } catch (error) {
    console.warn('[fork-cloud] Could not settle the cloud provider at start', error)
  }
}
