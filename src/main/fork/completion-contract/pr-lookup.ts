// BAD-2232 (FORK.md "Completion contract"): which pull request belongs to a workspace's branch. By
// itself gh asks one repository, the upstream one in a checkout with an upstream and a fork remote, so
// Orca asks the repositories the branch was pushed to, then gh's own for a pull request from there.
import { tailLines } from '#shared/fork/completion-contract'
import { errorMessage } from '#shared/errors/error-message'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { PrChecksPort } from './pr-checks'

export const PR_URL = /^https:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)$/u

const VIEW_FIELDS =
  'number,state,isDraft,headRefOid,statusCheckRollup,url,createdAt,mergedAt,baseRefName,headRefName,mergeStateStatus,reviewDecision'

export type PrView = {
  kind: 'view'
  number: number
  /** OPEN, CLOSED or MERGED. */
  state: string
  head: string
  url: string | null
  /** gh arguments that name this pull request and its repository. */
  selector: string[]
  view: Record<string, unknown>
}
type Unreadable = { kind: 'unreadable'; reason: string }

/** `selector` names the pull request to gh: its URL, a branch or a number, and maybe `-R <repository>`. */
export async function viewPr(port: PrChecksPort, selector: string[]): Promise<PrView | Unreadable> {
  let view: Record<string, unknown> | null
  try {
    view = JSON.parse(await port.gh(['pr', 'view', ...selector, '--json', VIEW_FIELDS]))
  } catch (error) {
    const reason = errorMessage(error)
    return { kind: 'unreadable', reason: `: ${tailLines(reason, 5)}` }
  }
  if (typeof view?.headRefOid !== 'string' || !view.headRefOid) {
    return { kind: 'unreadable', reason: '' }
  }
  const url = typeof view.url === 'string' && PR_URL.test(view.url) ? view.url : null
  return {
    kind: 'view',
    number: Number(view.number),
    state: String(view.state).toUpperCase(),
    head: view.headRefOid,
    url,
    selector: url ? [url] : selector,
    view
  }
}

/** The branch's pull request; of several, the one at the workspace's commit, an open one first. */
export async function findPr(
  port: PrChecksPort,
  branch: string,
  local: string
): Promise<PrView | Unreadable> {
  const repositories = await pushedRepositories(port, branch, local)
  const selectors =
    repositories.length === 0
      ? [[branch]]
      : [
          ...repositories.map((repo) => [branch, '-R', `${repo.host}/${repo.owner}/${repo.repo}`]),
          // gh names a pull request from another repository by the owner of its branch.
          ...repositories.map((repo) => [`${repo.owner}:${branch}`])
        ]
  const found: PrView[] = []
  let failure: Unreadable | null = null
  for (const selector of selectors) {
    const read = await viewPr(port, selector)
    if (read.kind === 'unreadable') {
      failure ??= read
    } else if (read.state === 'OPEN' && read.head === local) {
      return read
    } else {
      found.push(read)
    }
  }
  return (
    found.find((pr) => pr.state === 'MERGED' && pr.head === local) ??
    found.find((pr) => pr.state === 'OPEN') ??
    found[0] ??
    failure ?? { kind: 'unreadable', reason: '' }
  )
}

/** Where the branch was pushed: remotes with a copy of it (at the workspace's commit first), then the
 *  remote its git config pushes to. */
export async function pushedRepositories(
  port: Pick<PrChecksPort, 'git' | 'repositoryOf'>,
  branch: string,
  local: string
): Promise<(GitHubRepositoryIdentity & { host: string })[]> {
  const lines = async (args: string[]): Promise<string[]> => {
    try {
      return (await port.git(args)).split(/\r?\n/u).filter(Boolean)
    } catch {
      return []
    }
  }
  const remotes = await lines(['remote'])
  if (remotes.length === 0) {
    return []
  }
  const copies = await lines([
    'for-each-ref',
    '--format=%(objectname) %(refname)',
    ...remotes.map((remote) => `refs/remotes/${remote}/${branch}`)
  ])
  const configured = await lines([
    'for-each-ref',
    '--format=%(push:remotename) %(refname)',
    `refs/heads/${branch}`
  ])
  const copiedAt = (remote: string, commit = ''): boolean =>
    copies.some(
      (line) => line.startsWith(commit) && line.endsWith(` refs/remotes/${remote}/${branch}`)
    )
  const pushed = new Set([
    ...remotes.filter((remote) => local && copiedAt(remote, local)),
    ...remotes.filter((remote) => copiedAt(remote)),
    ...remotes.filter((remote) => configured.includes(`${remote} refs/heads/${branch}`))
  ])
  const found = new Map<string, GitHubRepositoryIdentity & { host: string }>()
  for (const remote of pushed) {
    const [url] = await lines(['remote', 'get-url', '--push', remote])
    const repo = url ? await port.repositoryOf(url).catch(() => null) : null
    if (repo) {
      const host = repo.host ?? 'github.com'
      const key = `${host}/${repo.owner}/${repo.repo}`.toLowerCase()
      found.set(key, found.get(key) ?? { ...repo, host })
    }
  }
  return [...found.values()]
}
