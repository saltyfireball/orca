import { describe, expect, it } from 'vitest'
import { reviewBaseCandidates } from './reviewer-gate-base'

const records = [
  'branch.team/made-by-orca.base refs/remotes/fork/main',
  'branch.other.base refs/remotes/origin/main'
].join('\n')
const reflog = [
  'commit: probe',
  'checkout: moving from team/made-by-orca to probe-own-name',
  'checkout: moving from other to team/made-by-orca'
].join('\n')

describe('reviewBaseCandidates (BAD-1529)', () => {
  it("takes the branch's own base record first", () => {
    expect(
      reviewBaseCandidates({
        branch: 'other',
        records,
        reflog,
        repoBaseRef: 'fork/main',
        remoteHead: 'origin/main'
      })
    ).toEqual(['origin/main', 'fork/main'])
  })

  it('follows a checkout -b back to the branch Orca made, before any setting', () => {
    expect(
      reviewBaseCandidates({
        branch: 'probe-own-name',
        records,
        reflog,
        repoBaseRef: 'upstream/dev',
        remoteHead: 'origin/main'
      })
    ).toEqual(['fork/main', 'upstream/dev', 'origin/main'])
  })

  it('uses the project setting, then a real upstream, then the default remote HEAD', () => {
    expect(
      reviewBaseCandidates({
        branch: 'loose',
        records,
        reflog,
        repoBaseRef: 'refs/remotes/fork/main',
        upstream: 'fork/release',
        remoteHead: 'origin/main'
      })
    ).toEqual(['fork/main', 'fork/release', 'origin/main'])
    expect(
      reviewBaseCandidates({ branch: 'loose', records: '', reflog: '', remoteHead: 'origin/main' })
    ).toEqual(['origin/main'])
  })

  it("skips an upstream that is the branch's own push target", () => {
    expect(
      reviewBaseCandidates({
        branch: 'team/feature',
        records: '',
        reflog: '',
        upstream: 'fork/team/feature',
        remoteHead: 'origin/main'
      })
    ).toEqual(['origin/main'])
  })

  it('drops refs that are not safe branch names, and loops in the reflog end', () => {
    expect(
      reviewBaseCandidates({
        branch: 'a',
        records: 'branch.b.base main; rm -rf x',
        reflog: 'checkout: moving from b to a\ncheckout: moving from a to b',
        repoBaseRef: '-x',
        upstream: 'a..b'
      })
    ).toEqual([])
    expect(reviewBaseCandidates({ branch: null, records, reflog })).toEqual([])
  })
})
