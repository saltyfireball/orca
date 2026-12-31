// BAD-1876 (FORK.md "Server updates", upstream's supervised server updater): upstream v1.4.311
// switched on remote updates for a server run as `orca serve --supervise` from the Linux tarball.
// Its release source was upstream's repository, so a fork server never found its own release, and
// an upstream tag that sorts above the fork's version (1.5.0 above 1.4.311001) would have
// installed stock Orca. The source is the fork's releases (through the fork's feed guard), only a
// fork release version (M.m.(p*1000+N)) is ever offered, and a check that finds no fork server
// package says the fork's own `orca servers update` is the way.
import {
  assertForkReleaseRepo,
  FORK_RELEASE_REPO,
  FORK_RELEASES_URL,
  isForkUpdateFeedUrl
} from '../../../shared/fork/fork-release-repo'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import type {
  OrcadReleaseResolution,
  resolveOrcadReleaseTarget
} from '../../orcad/updates/orcad-release-source'

/** Hook in orcad-release-source.ts: the releases a supervised server updates from. */
export function forkOrcadReleasesBaseUrl(): string {
  if (!isForkUpdateFeedUrl(`${FORK_RELEASES_URL}/`)) {
    throw new Error(`Not a fork release feed: ${FORK_RELEASES_URL}`)
  }
  return FORK_RELEASES_URL
}

/** Hook in orcad-release-age-policy.ts: the repository whose release dates a team's age policy reads. */
export function forkOrcadReleaseRepo(): string {
  return assertForkReleaseRepo(FORK_RELEASE_REPO)
}

/** A published fork release: M.m.(p*1000+N) with N from 1 to 999, and nothing after it. */
export function isForkServerReleaseVersion(version: string): boolean {
  const patch = /^\d{1,6}\.\d{1,6}\.(\d{4,9})$/.exec(version)?.[1]
  return patch !== undefined && Number(patch) % 1000 !== 0
}

/** Hook in orcad-remote-updater.ts: the default resolver offers only a fork release. */
export function forkOrcadReleaseResolver(
  resolve: typeof resolveOrcadReleaseTarget
): typeof resolveOrcadReleaseTarget {
  return async (options) => {
    const asked = options.targetTag?.trim()
    if (asked && !isForkServerReleaseVersion(normalizeTagToVersion(asked))) {
      return { available: false, reason: 'not-published' }
    }
    const resolved = await resolve(options)
    return resolved.available && !isForkServerReleaseVersion(resolved.release.version)
      ? { available: false, reason: 'not-published' }
      : resolved
  }
}

/**
 * Hook in orcad-release-check.ts: a newer version the fork has no server package for
 * is an error that names the fork's own update; undefined keeps upstream's not-available.
 */
export function forkOrcadNoPackageStatus(
  targetTag: string | undefined,
  resolved: OrcadReleaseResolution,
  currentVersion: string
): UpdateStatus | undefined {
  if (resolved.available || resolved.reason === 'non-stable-latest') {
    return undefined
  }
  const version = targetTag === undefined ? null : normalizeTagToVersion(targetTag.trim())
  if (
    version !== null &&
    isValidAppVersion(version) &&
    isValidAppVersion(currentVersion) &&
    compareAppVersions(version, currentVersion) <= 0
  ) {
    return undefined
  }
  return {
    state: 'error',
    message: `This server updates only from Blackfish releases, and ${version ?? 'the newest one'} has no Blackfish server package. Update it with orca servers update.`,
    userInitiated: true
  }
}
