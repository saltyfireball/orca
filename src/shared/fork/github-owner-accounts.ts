// BAD-1963 (FORK.md "GitHub account per owner"): which gh login a project's terminals and chats
// run as. A project's own GitHub account (upstream's per-project binding) comes first, then the
// login set for its remote's owner here; with neither, gh's own active login stays.
import {
  normalizeGhAccountBinding,
  type GhAccountBinding
} from '../github/accounts/account-binding'

export type ForkGitHubOwnerAccountSettings = {
  /** Fork (BAD-1963): a gh login per repository owner, by `owner` (github.com) or `host/owner`; terminals and chats of a project on that owner get its token as GH_TOKEN (GH_ENTERPRISE_TOKEN on a server). The login must be one `gh auth login` holds on this host. A project's own GitHub account comes first. */
  forkGitHubOwnerAccounts?: Record<string, string>
}

const OWNER_KEY = /^(?:([a-z0-9][a-z0-9.-]*(?::\d+)?)\/)?([a-z0-9][a-z0-9_.-]*)$/i

/** The gh login set for the owner of `remoteKey` (`host/owner/repo`), or null. */
export function githubOwnerAccountBinding(
  settings: unknown,
  remoteKey: string | null | undefined
): GhAccountBinding | null {
  const map =
    settings && typeof settings === 'object'
      ? (settings as ForkGitHubOwnerAccountSettings).forkGitHubOwnerAccounts
      : undefined
  const parts = remoteKey?.trim().toLowerCase().split('/') ?? []
  if (!map || typeof map !== 'object' || parts.length < 3 || !parts[0] || !parts[1]) {
    return null
  }
  const [host, owner] = parts
  let found: string | null = null
  for (const [key, login] of Object.entries(map)) {
    const match = OWNER_KEY.exec(key.trim())
    if (!match || typeof login !== 'string' || match[2].toLowerCase() !== owner) {
      continue
    }
    const keyHost = match[1]?.toLowerCase() ?? null
    if (keyHost === host) {
      found = login
      break
    }
    if (keyHost === null && host === 'github.com') {
      found = login
    }
  }
  return found === null ? null : normalizeGhAccountBinding({ host, user: found })
}
