// Blackfish's own links (BAD-1953, FORK.md "Blackfish first in About and Help"): where About, the
// Help menus, Settings, the star prompts and release notes point instead of upstream Orca's site
// and repository. The maker's website is a build define (forkBrandCompanyUrl), never a literal.
import { FORK_RELEASE_REPO, FORK_RELEASES_URL } from '../fork-release-repo'

export const FORK_REPO = FORK_RELEASE_REPO

const FORK_REPO_URL = `https://github.com/${FORK_REPO}`

/** The repository as a card or row shows it: "github.com/<owner>/<repo>". */
export const FORK_REPO_LABEL = `github.com/${FORK_REPO}`

export const FORK_LINKS = {
  github: FORK_REPO_URL,
  // Blackfish's docs: the repository's README (BAD-1985), which leads with what Blackfish adds.
  docs: `${FORK_REPO_URL}#readme`,
  newIssue: `${FORK_REPO_URL}/issues/new`,
  releases: FORK_RELEASES_URL
} as const

// A released fork version (1.4.300012); a dev build's version has a suffix and no release tag.
const RELEASED_VERSION = /^v?\d+\.\d+\.\d+$/

/** A version's release page on Blackfish's repository, or the releases list. */
export function forkReleaseNotesUrl(version: string | null | undefined): string {
  const trimmed = version?.trim() ?? ''
  return RELEASED_VERSION.test(trimmed)
    ? `${FORK_LINKS.releases}/tag/v${trimmed.replace(/^v/, '')}`
    : FORK_LINKS.releases
}
