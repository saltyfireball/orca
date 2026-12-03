// BAD-1367: every worker entry the server build emits beside orcad.js must be in ORCAD_ARTIFACTS,
// or the remote install never copies it and the feature behind it fails on every headless server.
// `orca usage tokens` stayed "still reading" on Linux servers because its worker entry was built
// but not shipped.
import { describe, expect, it } from 'vitest'
import {
  ORCAD_CHILD_ENTRY_POINTS,
  orcadChildOutputFilename
} from '../orcad-distribution/server-bundle/orcad-entry-build.mjs'
import { ORCAD_ARTIFACTS } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'

// Upstream builds these for the server but does not list them; they are upstream's to ship.
// Drop a name here once upstream lists it (the second test fails until then).
const UPSTREAM_UNSHIPPED = new Set([
  'codex-history-disk-usage-worker-entry.js',
  'codex-account-copies-worker-entry.js',
  'codex-rollout-history-references-worker-entry.js'
])

const shipped = new Set(ORCAD_ARTIFACTS.map((artifact) => artifact.filename))
const built = Object.values(ORCAD_CHILD_ENTRY_POINTS).map(orcadChildOutputFilename)

describe('orcad child entries ship with the server (BAD-1367)', () => {
  it('lists every built child entry in ORCAD_ARTIFACTS', () => {
    expect(shipped).toContain('fork-token-usage-worker-entry.js')
    expect(built.filter((file) => !shipped.has(file) && !UPSTREAM_UNSHIPPED.has(file))).toEqual([])
  })

  it('keeps the upstream exceptions current', () => {
    expect(
      [...UPSTREAM_UNSHIPPED].filter((file) => shipped.has(file) || !built.includes(file))
    ).toEqual([])
  })
})
