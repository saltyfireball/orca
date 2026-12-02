// BAD-1372 (FORK.md "Plain terminals skip a token account"): a plain terminal (a shell the user
// types in) followed the selected Claude account's folder. A token account's folder has no
// claude.ai login and its token goes only to launches Orca makes, so a typed `claude` there ran
// signed out or on whatever auth the shell had, not the host's own login. Plain terminals now read
// a pointer of their own that names the account's folder only when the account would really sign
// in there interactively; agent launches keep the stock pointer and env.
import { readFile } from 'node:fs/promises'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import {
  parseClaudeOAuthCredentialsJson,
  readClaudeOAuthCredentials
} from '../../rate-limits/providers/claude/claude-oauth-credentials'

/** The plain-terminal pointer beside a stock pointer file (a host path, or a WSL guest one). */
export function claudeTerminalPointerPath(pointerPath: string): string {
  return `${pointerPath}-terminal`
}

/** True when the folder `configDir` holds a claude.ai login (access or refresh token). */
export async function claudeFolderHasInteractiveLogin(configDir: string): Promise<boolean> {
  const read = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: configDir,
    keychainConfigDir: configDir
  })
  return Boolean(read.token || read.hasRefreshableCredentials)
}

/** The same check over a WSL guest folder read through its UNC path. */
export async function claudeGuestFolderHasInteractiveLogin(
  credentialsFile: string
): Promise<boolean> {
  try {
    const read = parseClaudeOAuthCredentialsJson(
      await readFile(credentialsFile, 'utf8'),
      'credentials-file'
    )
    return Boolean(read.token || read.hasRefreshableCredentials)
  } catch {
    return false
  }
}

const RECHECK_MS = 5_000

/**
 * Whether each token account folder has an interactive login, kept so the synchronous terminal env
 * can answer at once. Unknown reads as no login (System default), and a finished check that changes
 * the answer calls `onChange` so the plain-terminal pointer follows.
 */
export class ClaudeTerminalLoginCache {
  private readonly known = new Map<string, { login: boolean; checkedAt: number }>()
  private readonly running = new Map<string, Promise<void>>()

  constructor(
    private readonly onChange: () => void,
    private readonly check: (home: string) => Promise<boolean> = claudeFolderHasInteractiveLogin
  ) {}

  loggedIn(home: string): boolean {
    const entry = this.known.get(home)
    if (!entry || Date.now() - entry.checkedAt >= RECHECK_MS) {
      void this.refresh(home)
    }
    return entry?.login ?? false
  }

  refresh(home: string): Promise<void> {
    const running = this.running.get(home)
    if (running) {
      return running
    }
    const run = this.check(home)
      .catch(() => false)
      .then((login) => {
        const before = this.known.get(home)?.login ?? false
        this.known.set(home, { login, checkedAt: Date.now() })
        if (login !== before) {
          this.onChange()
        }
      })
      .finally(() => this.running.delete(home))
    this.running.set(home, run)
    return run
  }
}

/** A plain terminal follows `account`'s folder unless it is a token account with no login there. */
export function claudeTerminalFollowsAccount(
  account: Pick<ClaudeManagedAccount, 'tokenAuth'> | undefined,
  hasLogin: () => boolean
): boolean {
  return !account?.tokenAuth || hasLogin()
}
