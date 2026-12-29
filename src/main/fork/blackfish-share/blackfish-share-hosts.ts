// Blackfish share links and feeds (BAD-1890, FORK.md "Blackfish share links and feeds"): where the
// share API, the skill package downloads and the four feeds live under the chosen cloud provider.
// Upstream's addresses stay exactly as they were for the `orca` provider; `none` calls nothing,
// and Blackfish with no domain configured calls nothing either.
import {
  BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE,
  FORK_STABLY_CLOUD_OFF_MESSAGE
} from '../../../shared/fork/stably-cloud'
import { currentForkCloudProvider, forkCloudServiceUrl } from '../stably-cloud/stably-cloud-source'
import { FORK_RELEASES_URL } from '../../../shared/fork/fork-release-repo'

// BAD-1887: one message for Blackfish with no domain, whichever service stops.
export const FORK_CLOUD_DOMAIN_MISSING_MESSAGE = BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE

/** Blackfish's share origin now; null unless the provider is Blackfish with a domain. */
function blackfishShareUrl(): string | null {
  return currentForkCloudProvider() === 'blackfish' ? forkCloudServiceUrl('share') : null
}

/** What a phone's artifact list is told (BAD-2229): Blackfish's share origin while it is chosen, else nothing. */
export function forkPhoneShareOrigin(): { shareOrigin?: string } {
  const share = blackfishShareUrl()
  return share ? { shareOrigin: new URL(share).origin } : {}
}

/** The share API's default origin: upstream's for `orca`, Blackfish's share host for `blackfish`. */
export function forkShareApiDefault(upstreamDefault: string): string {
  const provider = currentForkCloudProvider()
  if (provider === 'none') {
    throw new Error(FORK_STABLY_CLOUD_OFF_MESSAGE)
  }
  if (provider === 'orca') {
    return upstreamDefault
  }
  const share = forkCloudServiceUrl('share')
  if (!share) {
    throw new Error(FORK_CLOUD_DOMAIN_MISSING_MESSAGE)
  }
  return share
}

/** First-party share hosts: upstream's domains, plus Blackfish's share host only while it is chosen. */
export function forkShareFirstPartyDomains(upstream: readonly string[]): string[] {
  const share = blackfishShareUrl()
  return share ? [...upstream, new URL(share).hostname] : [...upstream]
}

/** Skill and bot package download origins: Blackfish's grants point at its share host itself. */
export function forkSkillDownloadOrigins(upstream: readonly string[]): string[] {
  const share = blackfishShareUrl()
  return share ? [...upstream, new URL(share).origin] : [...upstream]
}

/**
 * The address of one of upstream's feeds (an https://orca.dev/... URL) under the current provider:
 * the same URL for `orca`, the same path on Blackfish's feeds host, null when nothing may be called.
 */
export function forkFeedUrl(upstreamUrl: string): string | null {
  const provider = currentForkCloudProvider()
  if (provider === 'orca') {
    return upstreamUrl
  }
  const base = provider === 'blackfish' ? forkCloudServiceUrl('feeds') : null
  return base ? new URL(new URL(upstreamUrl).pathname, base).toString() : null
}

/** forkFeedUrl for callers that stop by throwing. */
export function requireForkFeedUrl(upstreamUrl: string): string {
  const url = forkFeedUrl(upstreamUrl)
  if (!url) {
    throw new Error(
      currentForkCloudProvider() === 'blackfish'
        ? FORK_CLOUD_DOMAIN_MISSING_MESSAGE
        : FORK_STABLY_CLOUD_OFF_MESSAGE
    )
  }
  return url
}

/**
 * Where "full release notes" points: Blackfish's releases whatever the cloud provider (BAD-1953),
 * since every update a Blackfish build installs is a Blackfish release, not upstream's changelog.
 */
export function forkChangelogPageUrl(_upstreamUrl: string): string {
  return FORK_RELEASES_URL
}
