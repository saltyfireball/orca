// BAD-1963 (FORK.md "GitHub account per owner"): a terminal or chat Orca starts in a workspace of a
// local project runs gh and git as the project's GitHub account (its own binding, else the login set
// for its remote's owner in `forkGitHubOwnerAccounts`). The login's token is read with
// `gh auth token --user` (upstream's cached resolver) and set as GH_TOKEN, or GH_ENTERPRISE_TOKEN for
// a GitHub server, for that child only; any token the app's own env carried is dropped. A token that
// cannot be read leaves the env as it was (gh's active login). Keep electron out of this file.
import type { Repo } from '../../../shared/repository/repo-types'
import {
  ghTokenEnvVarForHost,
  normalizeGhAccountBinding,
  type GhAccountBinding
} from '../../../shared/github/accounts/account-binding'
import { githubOwnerAccountBinding } from '../../../shared/fork/github-owner-accounts'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import { withForkWorktreePortEnvs } from '../worktree-ports/worktree-ports-service'

export type ForkGitHubOwnerAccountStore = {
  getSettings: () => unknown
  getRepos?: () => readonly Repo[]
}

type TokenResolver = (binding: GhAccountBinding) => Promise<string>

const TOKEN_WAIT_MS = 5_000
const AMBIENT_TOKEN_KEYS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN'
] as const

let store: ForkGitHubOwnerAccountStore | null = null

/** Points the feature at this host's profile store, in the desktop app and on a server alike. */
export function installForkGitHubOwnerAccounts(next: ForkGitHubOwnerAccountStore | null): void {
  store = next
}

/** The GitHub account a workspace's children run as, or null for gh's active login. */
export function forkGitHubAccountForWorkspace(
  worktreeId: string | null | undefined
): GhAccountBinding | null {
  if (!store || !worktreeId) {
    return null
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = (store.getRepos?.() ?? []).find((candidate) => candidate.id === repoId)
  // A project on an SSH target, a paired runtime or in WSL runs its own gh with its own logins.
  if (!repo || getStoredRepoExecutionHostId(repo) !== 'local' || parseWslUncPath(repo.path)) {
    return null
  }
  return (
    normalizeGhAccountBinding(repo.ghAccount) ??
    githubOwnerAccountBinding(store.getSettings(), repo.gitRemoteIdentity?.canonicalKey)
  )
}

async function defaultResolver(binding: GhAccountBinding): Promise<string> {
  const { resolveGhAccountToken } = await import('../../github/accounts/gh-account-token')
  return resolveGhAccountToken(binding)
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/** `env` with the workspace's GitHub account token, or `env` unchanged when it has none. */
export async function forkWithGitHubAccountEnv<E extends Record<string, string> | undefined>(
  env: E,
  worktreeId: string | null | undefined,
  resolveToken: TokenResolver = defaultResolver
): Promise<E> {
  if (!env) {
    return env
  }
  const binding = forkGitHubAccountForWorkspace(worktreeId)
  if (!binding) {
    return env
  }
  let token: string
  try {
    token = await within(resolveToken(binding), TOKEN_WAIT_MS)
  } catch (error) {
    console.warn('[fork-github-account] no token for the workspace account; gh keeps its login', {
      host: binding.host,
      user: binding.user,
      error: error instanceof Error ? error.message : String(error)
    })
    return env
  }
  const next: Record<string, string> = { ...env }
  for (const key of AMBIENT_TOKEN_KEYS) {
    delete next[key]
  }
  next[ghTokenEnvVarForHost(binding.host)] = token
  return next as E
}

/** A structured (chat) launch's env with the workspace's GitHub account, then its port block on both. */
export async function forkStructuredLaunchEnvs(
  env: Record<string, string>,
  sessionEnv: Record<string, string> | null,
  workspaceId: string
): Promise<ReturnType<typeof withForkWorktreePortEnvs>> {
  return withForkWorktreePortEnvs(
    await forkWithGitHubAccountEnv(env, workspaceId),
    sessionEnv,
    workspaceId
  )
}
