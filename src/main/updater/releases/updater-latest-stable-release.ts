import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import {
  getPlatformManifestStatus,
  requestReleaseHead,
  type PlatformManifestStatus
} from './updater-release-readiness'
import { raceWithAbort } from './updater-release-delay'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
import * as fork from '../../../shared/fork/fork-release-repo'
import { noteUpdateCheckRequest } from '../../fork/dev-update/update-check-trace'

// Fork: the fork's latest release, never upstream's (FORK.md).
const LATEST_RELEASE_URL = `${fork.FORK_RELEASES_URL}/latest`
let inFlightLatestReleaseTag: Promise<string | null> | null = null

async function resolveLatestStableTagName(signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) {
    return null
  }
  const existing = inFlightLatestReleaseTag
  if (existing) {
    return raceWithAbort(existing, signal)
  }
  const load = (async (): Promise<string | null> => {
    try {
      // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
      const response = await requestReleaseHead(LATEST_RELEASE_URL, 'manual')
      if (!response?.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
        // Fork (BAD-1854)
        noteUpdateCheckRequest('latest-release', LATEST_RELEASE_URL, {
          status: response?.statusCode ?? null,
          error: response
            ? 'answered without a redirect to a release'
            : 'no answer (timeout or network error)'
        })
        return null
      }
      const target = new URL(response.redirectUrl, LATEST_RELEASE_URL)
      const match = target.pathname.match(fork.FORK_RELEASE_TAG_PATH_RE)
      if (target.origin !== 'https://github.com' || !match) {
        return null
      }
      const tag = decodeURIComponent(match[1])
      const version = normalizeTagToVersion(tag)
      return !isValidVersion(version) || isPrereleaseVersion(version) ? null : tag
    } catch {
      return null
    }
  })()
  inFlightLatestReleaseTag = load
  void load.finally(() => {
    if (inFlightLatestReleaseTag === load) {
      inFlightLatestReleaseTag = null
    }
  })
  return raceWithAbort(load, signal)
}

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
  /** The latest stable tag when it is newer than currentVersion but its asset is not ready. */
  notReadyTag?: string
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION,
  options: {
    probeTagReadiness?: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>
    skipDaemonProtocolHold?: boolean
    signal?: AbortSignal
  } = {}
): Promise<LatestStableReleaseTagResult> {
  if (options.signal?.aborted) {
    return { tag: null }
  }
  try {
    const tag = await resolveLatestStableTagName(options.signal)
    if (!tag) {
      return { tag: null }
    }
    const version = normalizeTagToVersion(tag)
    const manifest = await (options.probeTagReadiness ?? getPlatformManifestStatus)(
      tag,
      options.signal
    )
    if (manifest.readiness !== 'ready') {
      return manifest.readiness === 'not-ready' && compareVersions(version, currentVersion) > 0
        ? { tag: null, notReadyTag: tag }
        : { tag: null }
    }
    return !options.skipDaemonProtocolHold &&
      isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
      ? { tag: null, daemonProtocolHeldTag: tag }
      : { tag }
  } catch {
    return { tag: null }
  }
}
