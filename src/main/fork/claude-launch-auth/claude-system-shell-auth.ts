// BAD-1202 (FORK.md "Claude launches drop the shell's auth"): System default means what a plain
// `claude` on this host gets. A host whose System default folder has no login of its own signs in
// with the token its shell profile exports, so a System default launch keeps that token there; the
// shell's auth is dropped only where it would override a real login.
import { resolve } from 'node:path'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { claudeAuthEnvNames, inheritedClaudeAuthEntries } from './claude-inherited-auth'

/**
 * True when the System default folder `configDir` holds a claude.ai login of its own (an access or
 * refresh token in its credentials file, or its Keychain item on macOS). A store that cannot be
 * read proves no login, so the shell's auth, the only one that host can use then, stays.
 */
export async function claudeSystemDefaultHasOwnLogin(configDir: string): Promise<boolean> {
  const read = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: configDir,
    keychainConfigDir: configDir,
    unsuffixedKeychainFallback: true
  })
  return Boolean(read.token || read.hasRefreshableCredentials)
}

/** Whether a launch on `route` keeps the auth the shell exported: System default with no login. */
export async function keepsShellClaudeAuth(
  route: 'system' | 'managed',
  configDir: string
): Promise<boolean> {
  return route === 'system' && !(await claudeSystemDefaultHasOwnLogin(configDir))
}

/**
 * Put the shell's auth back on a System default launch whose folder has no login (claudeChildEnv
 * removed it before the account was known), in place; returns the names put back. A value the
 * user's Claude env setting or the account set is never replaced.
 */
export async function restoreShellClaudeAuthOnSystemDefault(
  env: Record<string, string>,
  sources: {
    inheritedEnv: Readonly<Record<string, string>>
    overlay: Readonly<Record<string, string>> | undefined
  },
  account: { route: 'system' | 'managed'; home: string }
): Promise<string[]> {
  const entries = inheritedClaudeAuthEntries(sources.inheritedEnv, sources.overlay).filter(
    ([key]) => env[key] === undefined
  )
  if (entries.length === 0 || !(await keepsShellClaudeAuth(account.route, account.home))) {
    return []
  }
  for (const [key, value] of entries) {
    env[key] = value
  }
  return claudeAuthEnvNames(Object.fromEntries(entries))
}

/** A listing or probe run for the account folder `home`: System default when it is that folder. */
export function restoreShellClaudeAuthForHome(
  env: Record<string, string>,
  sources: Parameters<typeof restoreShellClaudeAuthOnSystemDefault>[1],
  home: string,
  systemHome: string | undefined = getClaudeProfileRouter()?.systemDefaultHome()
): Promise<string[]> {
  const system = !systemHome || resolve(systemHome) === resolve(home)
  return restoreShellClaudeAuthOnSystemDefault(env, sources, {
    route: system ? 'system' : 'managed',
    home
  })
}
