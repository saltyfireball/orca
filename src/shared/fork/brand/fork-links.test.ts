// BAD-1953: Blackfish's own links (FORK.md "Blackfish first in About and Help"): release notes open
// Blackfish's release page for a released version, and its releases list for a dev build or none,
// through upstream's own release-notes helper.
import { describe, expect, it } from 'vitest'
import { FORK_LINKS, forkReleaseNotesUrl } from './fork-links'
import { getReleaseNotesUrlForVersion } from '../../updater/release-channel'

describe("Blackfish's links (BAD-1953)", () => {
  it("are Blackfish's repository, its docs (BAD-1985), its issue page and its releases", () => {
    expect(FORK_LINKS).toEqual({
      github: 'https://github.com/saltyfireball/orca',
      docs: 'https://github.com/saltyfireball/orca#readme',
      newIssue: 'https://github.com/saltyfireball/orca/issues/new',
      releases: 'https://github.com/saltyfireball/orca/releases'
    })
  })

  it("release notes open Blackfish's release, or its list for a dev build", () => {
    expect(forkReleaseNotesUrl('1.4.300012')).toBe(
      'https://github.com/saltyfireball/orca/releases/tag/v1.4.300012'
    )
    expect(getReleaseNotesUrlForVersion('v1.4.300012')).toBe(
      'https://github.com/saltyfireball/orca/releases/tag/v1.4.300012'
    )
    expect(getReleaseNotesUrlForVersion('1.4.300012-dev.0123456789ab')).toBe(
      'https://github.com/saltyfireball/orca/releases'
    )
    expect(getReleaseNotesUrlForVersion(null)).toBe(
      'https://github.com/saltyfireball/orca/releases'
    )
  })
})
