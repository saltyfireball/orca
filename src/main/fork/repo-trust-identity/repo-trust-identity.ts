// BAD-2173 (FORK.md "Always trust belongs to one repository"): Always trust was saved under the
// project's id, which stays with the folder. With another repository put at that path, its orca.yaml
// setup ran unasked and an agent's create ran its hooks and filters. The approval now names the
// repository it was given to (its first commit, else its origin), and every use on the host first
// checks that this repository is still there. Another one there ends the approval, so a person is
// asked again; approvals of single scripts stay, since they name the exact text.
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import {
  approvedOrcaHookContentHashes,
  canUseRepoWideTrust
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { TrustedOrcaHookRepository } from '#shared/workspace-setup/orca-yaml-hook-types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import {
  forkUpdateStoreTrustedOrcaHooks,
  getCommittedStoreTrustedOrcaHooks
} from '../../runtime/client/mutate-trusted-orca-hooks'
import { resolveWorktreeCreateRoute } from '../../workspaces/creation/worktree-create-execution-host-route'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'

type Store = Parameters<typeof forkUpdateStoreTrustedOrcaHooks>[0] &
  Parameters<typeof getLocalProjectWorktreeGitOptions>[0] & {
    getRepos(): readonly { id: string }[]
  }

type Git = (...args: string[]) => Promise<string>

function repositoryGit(store: Store, repo: Repo): Git {
  const options = getLocalProjectWorktreeGitOptions(store, repo)
  // Offline: a missing commit in a partial clone would otherwise be fetched by the checkout's config.
  return async (...args) =>
    (
      await gitExecFileAsync(args, { cwd: repo.path, ...options, env: offlineGitEnv() })
    ).stdout.trim()
}

type RepositoryNow = TrustedOrcaHookRepository & { shallow: boolean }

/** Throws when git cannot read the folder, which says nothing about whose repository it is. */
async function readRepository(git: Git): Promise<RepositoryNow> {
  const shallow = (await git('rev-parse', '--is-shallow-repository')) === 'true'
  // A shallow clone's oldest commit is only where it was cut, and a new repository has none.
  const hasCommit =
    !shallow &&
    (await git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}').then(Boolean, () => false))
  const firstCommit = hasCommit
    ? (await git('rev-list', '--first-parent', '--max-parents=0', 'HEAD')).split('\n')[0]
    : undefined
  const remote = normalizeGitRemoteUrl(
    await git('config', '--get', 'remote.origin.url').catch(() => '')
  )
  return { shallow, ...(firstCommit ? { firstCommit } : {}), ...(remote ? { remote } : {}) }
}

/** The repository to remember with the approval, or null when another one is there now. */
async function matchRepository(
  git: Git,
  trusted: TrustedOrcaHookRepository | undefined
): Promise<TrustedOrcaHookRepository | null> {
  const known = trusted?.firstCommit
  if (
    known &&
    (await git('cat-file', '-e', known).then(
      () => true,
      () => false
    ))
  ) {
    return trusted
  }
  const { shallow, ...now } = await readRepository(git)
  if (!known && !trusted?.remote) {
    // Trust saved before this, or given to a repository with nothing to name it by.
    return now
  }
  if (known && now.firstCommit === known) {
    return trusted
  }
  const comparable = Boolean(known && now.firstCommit) && !shallow
  return !comparable && now.remote && now.remote === trusted?.remote ? { ...now, ...trusted } : null
}

const settling = new Map<string, Promise<boolean>>()

async function settle(store: Store, repo: Repo): Promise<boolean> {
  const all = getCommittedStoreTrustedOrcaHooks(store)[repo.id]?.all
  if (!all) {
    return false
  }
  let repository: TrustedOrcaHookRepository | null
  try {
    repository = await matchRepository(repositoryGit(store, repo), all.repository)
  } catch (error) {
    console.warn(`[hooks] could not check which repository is trusted at ${repo.path}:`, error)
    return false
  }
  const unchanged = JSON.stringify(all)
  if (repository && JSON.stringify(repository) === JSON.stringify(all.repository)) {
    return false
  }
  const save = forkUpdateStoreTrustedOrcaHooks(store, (current) => {
    const entry = current[repo.id]
    // A person decided again meanwhile: theirs stands, and the next use checks it.
    if (!entry?.all || JSON.stringify(entry.all) !== unchanged) {
      return current
    }
    const { all: _ended, ...scripts } = entry
    return {
      ...current,
      [repo.id]: repository ? { ...entry, all: { ...entry.all, repository } } : scripts
    }
  })
  if (repository) {
    await save.catch((error: unknown) => {
      console.warn('[hooks] could not save which repository is trusted:', error)
    })
    return false
  }
  // Not caught: an approval that could not be ended would still run the other repository's setup.
  await save
  return true
}

/**
 * Checks this host's Always trust of `repo` against the repository at its path, before a use of it.
 * True when another repository was there and the approval has just ended.
 */
export function forkSettleRepoTrust(store: Store, repo: Repo): Promise<boolean> {
  try {
    if (
      isFolderRepo(repo) ||
      !canUseRepoWideTrust(getCommittedStoreTrustedOrcaHooks(store), store.getRepos(), repo.id) ||
      resolveWorktreeCreateRoute(repo).kind !== 'local'
    ) {
      return Promise.resolve(false)
    }
  } catch {
    return Promise.resolve(false)
  }
  const running = settling.get(repo.id)
  if (running) {
    return running
  }
  const started = settle(store, repo).finally(() => settling.delete(repo.id))
  settling.set(repo.id, started)
  return started
}

type CreateRequest = {
  forkRepoProgramsOff?: true
  approvedSetupHash?: string
  approvedSetupHashes?: string[]
  forkTrustReplaced?: true
}

/**
 * Before a create: settles the trust and, when it ended, has the reply carry the setup it skipped,
 * so a window or phone that still thought the project trusted asks the person.
 */
export async function forkSettleRepoTrustForCreate(
  request: CreateRequest,
  store: Store,
  repo: Repo
): Promise<void> {
  if (!(await forkSettleRepoTrust(store, repo))) {
    return
  }
  request.forkTrustReplaced = true
  if (
    request.forkRepoProgramsOff !== true &&
    request.approvedSetupHash === undefined &&
    request.approvedSetupHashes === undefined
  ) {
    request.approvedSetupHashes = approvedOrcaHookContentHashes(
      getCommittedStoreTrustedOrcaHooks(store),
      repo.id,
      'setup'
    )
  }
}

export const FORK_TRUST_REPLACED =
  'orca.yaml setup did not run: the project was set to Always trust, but another repository is at its path now. A person can approve this one from the Orca window.'

export function forkTrustReplacedWarning(
  request: object,
  mismatch: unknown,
  warning: string | undefined
): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only an optional flag is read, compared with true.
  if ((request as CreateRequest).forkTrustReplaced !== true || !mismatch) {
    return warning
  }
  return warning ? `${warning} Also ${FORK_TRUST_REPLACED}` : FORK_TRUST_REPLACED
}
