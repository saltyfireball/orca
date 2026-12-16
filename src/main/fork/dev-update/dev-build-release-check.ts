// Dev build release check (BAD-1854, FORK.md "Dev build lane"): a Dev build (X.Y.Z-dev.N) is
// newer than the newest release once it is installed. Its release check read the releases feed,
// found nothing newer, then went on to stock Orca's stable fallback anyway: it resolved the
// latest release, probed its manifest and every asset (each on a 5 second timeout) and pinned it,
// only for electron-updater to find it older. When GitHub answered slowly, one of those probes
// timed out and the check failed with "Couldn't reach the update server", although nothing newer
// existed. On a Dev build, a feed that lists releases and none newer is the answer: not available.
import { isForkDevBuildVersion } from '../../../shared/fork/update-channel'
import type { FetchNewerReleaseTagsResult } from '../../updater/releases/updater-prerelease-feed'

export function forkDevBuildNewerThanReleases(
  currentVersion: string,
  result: FetchNewerReleaseTagsResult
): boolean {
  // An empty feed (only dev pre-releases among its newest entries) proves nothing: the stable
  // fallback then still finds the newest release.
  return (
    isForkDevBuildVersion(currentVersion) &&
    result.state === 'no-newer' &&
    result.hadChannelCandidates === true &&
    !result.daemonProtocolHeldTag
  )
}
