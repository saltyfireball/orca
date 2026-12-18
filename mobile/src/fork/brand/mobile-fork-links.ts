// Blackfish first on the phone (BAD-1953, FORK.md "Blackfish first in About and Help"): a Blackfish
// build's About screen links Blackfish's GitHub instead of upstream's repository, website and X
// account, Support opens Blackfish's issue page and a desktop update opens Blackfish's releases. An upstream build keeps upstream's links.
import { FORK_LINKS, FORK_REPO } from '../../../../src/shared/fork/brand/fork-links'
import { isBlackfishMobileBuild } from './mobile-fork-brand'

const BLACKFISH_BUILD = isBlackfishMobileBuild()

/** Upstream's About rows: its website, repository and X account. */
export type MobileAboutLinkKey = 'website' | 'source' | 'social'

/**
 * The About screen's link rows a build shows, with each row's shown handle and URL. A Blackfish build
 * shows only its own repository; upstream's site and X account are not Blackfish's.
 */
export function mobileForkAboutLinks<
  T extends { key: MobileAboutLinkKey; handle: string; url: string }
>(upstream: readonly T[], blackfish = BLACKFISH_BUILD): T[] {
  if (!blackfish) {
    return [...upstream]
  }
  return upstream
    .filter((link) => link.key === 'source')
    .map((link) => ({ ...link, handle: FORK_REPO, url: FORK_LINKS.github }))
}

/** Where "Open GitHub Releases" goes for a desktop update: Blackfish's releases on its build. */
export function mobileForkReleasesUrl(upstream: string, blackfish = BLACKFISH_BUILD): string {
  return blackfish ? FORK_LINKS.releases : upstream
}

/** Settings' Support row: Blackfish's new-issue page on a Blackfish build. */
export function mobileForkSupportUrl(upstream: string, blackfish = BLACKFISH_BUILD): string {
  return blackfish ? FORK_LINKS.newIssue : upstream
}
