// BAD-1935 (FORK.md "Relay pairing re-reads the account's capabilities"): the desktop counts Relay
// as included only when the saved session's capabilities carry relay.use, and a personal account
// re-reads them about hourly (team-policy-refresh.ts). So a change on the service (Relay granted
// after the person signed in) kept the pairing step at "isn't included with this account" until a
// restart. A Relay pairing mint that fails as not included now re-reads the account's capabilities
// once and mints again. Each open of the pairing step and each Retry mints, so either shows the
// change. Throttled per user data folder: a Retry storm reads them at most every REFRESH_EVERY_MS.
import { refreshCurrentOrcaProfileAuth } from '../../orca-profiles/cloud-auth/profile-cloud-capability-refresh'

export const RELAY_ENTITLEMENT_REFRESH_EVERY_MS = 15_000

const lastRefreshAt = new Map<string, number>()

function isRelayNotEntitled(error: unknown): boolean {
  return error instanceof Error && error.message === 'relay_not_entitled'
}

function takeRefreshSlot(userDataPath: string, now: number): boolean {
  const last = lastRefreshAt.get(userDataPath)
  // A clock rollback must not stretch the wait.
  if (last !== undefined && now >= last && now - last < RELAY_ENTITLEMENT_REFRESH_EVERY_MS) {
    return false
  }
  lastRefreshAt.set(userDataPath, now)
  return true
}

/** Runs a Relay pairing mint; when it fails as not included, re-reads capabilities once and retries. */
export async function forkMintAfterRelayEntitlementRefresh<T>(
  userDataPath: string,
  mint: () => Promise<T>,
  now: () => number = Date.now
): Promise<T> {
  try {
    return await mint()
  } catch (error) {
    if (!isRelayNotEntitled(error) || !takeRefreshSlot(userDataPath, now())) {
      throw error
    }
    const refreshed = await refreshCurrentOrcaProfileAuth(userDataPath).catch(() => null)
    if (refreshed?.status !== 'refreshed') {
      throw error
    }
    // The mint's own reconcile reads the refreshed session, so a granted relay.use opens Relay.
    return await mint()
  }
}
