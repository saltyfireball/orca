import { describe, expect, it } from 'vitest'
import { reviewBaseCandidates, reviewBaseProblem } from './reviewer-gate-base'
import { forkCreationBaseMeta, readForkCreationBase } from './review-creation-base'

const SHA = 'a'.repeat(40)

describe('reviewBaseCandidates (BAD-1529, BAD-1547)', () => {
  it('uses the project setting, then the default remote HEAD', () => {
    expect(
      reviewBaseCandidates({ repoBaseRef: 'refs/remotes/fork/main', remoteHead: 'origin/main' })
    ).toEqual(['fork/main', 'origin/main'])
    expect(reviewBaseCandidates({ remoteHead: 'origin/main' })).toEqual(['origin/main'])
  })

  it('drops refs that are not safe branch names, and HEAD itself', () => {
    expect(reviewBaseCandidates({ repoBaseRef: '-x', remoteHead: 'a..b' })).toEqual([])
    expect(reviewBaseCandidates({ repoBaseRef: 'HEAD', remoteHead: 'main; rm -rf x' })).toEqual([])
  })
})

describe('reviewBaseProblem (BAD-1547)', () => {
  const base = { ref: 'fork/main', sha: SHA }

  it('refuses a ref from the checkout that is the head itself, even with uncommitted changes', () => {
    expect(reviewBaseProblem({ base, headSha: SHA, recorded: false, changedFiles: 3 })).toContain(
      'would cover nothing'
    )
  })

  it("takes Orca's own record at the head while there are uncommitted changes, not without", () => {
    expect(reviewBaseProblem({ base, headSha: SHA, recorded: true, changedFiles: 2 })).toBeNull()
    expect(reviewBaseProblem({ base, headSha: SHA, recorded: true, changedFiles: 0 })).toContain(
      'nothing has changed since'
    )
  })

  it('takes any base that is not the head', () => {
    const head = 'b'.repeat(40)
    expect(reviewBaseProblem({ base, headSha: head, recorded: false, changedFiles: 0 })).toBeNull()
  })
})

describe('the creation base Orca records (BAD-1547)', () => {
  it('records the base and the commit of a branch Orca created', () => {
    expect(forkCreationBaseMeta({ head: SHA, ref: 'fork/main', existingBranch: false })).toEqual({
      forkCreationBase: { ref: 'fork/main', sha: SHA }
    })
  })

  it('records nothing for a branch that already existed, or without a full commit id', () => {
    expect(forkCreationBaseMeta({ head: SHA, ref: 'fork/main', existingBranch: true })).toEqual({})
    expect(forkCreationBaseMeta({ head: 'abc', ref: 'fork/main', existingBranch: false })).toEqual(
      {}
    )
    expect(forkCreationBaseMeta({ head: SHA, ref: undefined, existingBranch: false })).toEqual({})
  })

  it('reads back only a well-formed record', () => {
    expect(readForkCreationBase({ ref: 'fork/main', sha: SHA })).toEqual({
      ref: 'fork/main',
      sha: SHA
    })
    expect(readForkCreationBase({ ref: 'fork/main', sha: 'HEAD' })).toBeNull()
    expect(readForkCreationBase({ ref: 'fork/main', sha: `${SHA}; rm -rf x` })).toBeNull()
    expect(readForkCreationBase(null)).toBeNull()
  })
})
