/**
 * Fork (BAD-1892): only upstream's own iPhone app (com.stably.orca.mobile) asks the App Store for a
 * newer version. The Blackfish app has another bundle id and updates through TestFlight, so a newer
 * Orca listing must not tell it to update.
 */
export const UPSTREAM_IOS_BUNDLE_ID = 'com.stably.orca.mobile'

export function isUpstreamIosApp(bundleId: string | null | undefined): boolean {
  return bundleId === UPSTREAM_IOS_BUNDLE_ID
}
