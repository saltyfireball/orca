// BAD-2254 (FORK.md "Completion contract"): a linked pull request number names one in each repository
// of a fork checkout. Of those, the workspace shows the one whose head is its branch, looked for in the
// repositories BAD-2232 names: where the branch was pushed. With none of its branch, the first hit
// stands, as before.
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  sameOwnerRepo,
  type HostedReviewLocalGitOptions
} from '../../github/client/github-exec-scope'
import { isRepositoryInaccessibleError } from '../../github/client/gh-error-predicates'
import {
  pullRequestMatchesHeadRepository,
  type PullRequestLookupData
} from '../../github/client/lookup/pull-request-lookup-data'
import { getGitHubApiRepositoryForRemoteUrl } from '../../github/repositories/github-api-repository-remote-probe'
import { pushedRepositories } from '../completion-contract/pr-lookup'

type Found = { data: PullRequestLookupData | null; dataRepo: OwnerRepo | null }

export async function forkLinkedPROfBranch(
  found: Found,
  branch: {
    repoPath: string
    branchName: string
    headOid: string | null
    connectionId?: string | null
    localGitOptions: HostedReviewLocalGitOptions
    /** Origin's repository. */
    headRepo: OwnerRepo | null
    /** The repositories the number was looked up in. */
    candidates: OwnerRepo[]
  },
  lookUp: (repository: OwnerRepo) => Promise<Found>
): Promise<Found> {
  const { repoPath, branchName, connectionId, localGitOptions } = branch
  const ofBranch = ({ data, dataRepo }: Found, heads: readonly OwnerRepo[]): boolean =>
    data?.headRefName === branchName &&
    heads.some((head) => pullRequestMatchesHeadRepository(data, dataRepo, head))
  const origin = branch.headRepo ? [branch.headRepo] : []
  if (!branchName || ofBranch(found, origin)) {
    return found
  }
  const pushed = await pushedRepositories(
    {
      git: async (args) =>
        (await gitExecFileAsync(args, { cwd: repoPath, ...localGitOptions })).stdout,
      repositoryOf: (url) =>
        getGitHubApiRepositoryForRemoteUrl(repoPath, url, connectionId, localGitOptions)
    },
    branchName,
    branch.headOid ?? ''
  )
  const heads = [...pushed, ...origin]
  if (ofBranch(found, heads)) {
    return found
  }
  const read = found.dataRepo ? [found.dataRepo] : branch.candidates
  const others = [...pushed, ...branch.candidates].filter(
    (repo, index, all) =>
      !read.some((done) => sameOwnerRepo(done, repo)) &&
      all.findIndex((other) => sameOwnerRepo(other, repo)) === index
  )
  for (const repository of others) {
    try {
      const other = await lookUp(repository)
      if (ofBranch(other, heads)) {
        return other
      }
    } catch (error) {
      // A repository this login cannot read hides no pull request it could show.
      if (!isRepositoryInaccessibleError(error)) {
        throw error
      }
    }
  }
  return found
}
