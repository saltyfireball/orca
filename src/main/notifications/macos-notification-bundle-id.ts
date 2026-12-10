import { runningForkBundleId } from '../fork/fork-app-identity'

const MACOS_PACKAGED_BUNDLE_ID = 'com.stablyai.orca'

// Dev launches run a rebranded Electron.app whose bundle ID the launcher exports. Fork: the
// running app's own bundle ID (the fork ships under its own).
export function getMacosNotificationBundleId(): string {
  return process.env.ORCA_DEV_MACOS_BUNDLE_ID ?? runningForkBundleId() ?? MACOS_PACKAGED_BUNDLE_ID
}
