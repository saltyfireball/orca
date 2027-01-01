// BAD-1367: every worker entry the server build emits beside orcad.js must be in ORCAD_ARTIFACTS,
// or the remote install never copies it and the feature behind it fails on every headless server.
// `orca usage tokens` stayed "still reading" on Linux servers because its worker entry was built
// but not shipped; BAD-1398 shipped the three Codex history entries the same way.
// An entry a server never starts would be the only reason to leave one out: name it here with why.
import { describe, expect, it } from 'vitest'
import {
  ORCAD_CHILD_ENTRY_POINTS,
  orcadChildOutputFilename
} from '../orcad-distribution/server-bundle/orcad-entry-build.mjs'
import { ORCAD_ARTIFACTS } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'

const shipped = new Set(ORCAD_ARTIFACTS.map((artifact) => artifact.filename))
const built = Object.values(ORCAD_CHILD_ENTRY_POINTS).map(orcadChildOutputFilename)

describe('orcad child entries ship with the server (BAD-1367)', () => {
  it('lists every built child entry in ORCAD_ARTIFACTS', () => {
    expect(shipped).toContain('fork-token-usage-worker-entry.js')
    expect(shipped).toContain('fork-state-backup-worker-entry.js')
    expect(built.filter((file) => !shipped.has(file))).toEqual([])
  })
})
