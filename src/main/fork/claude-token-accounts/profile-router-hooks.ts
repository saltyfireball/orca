// Fork hooks for claude-profile-router.ts. That upstream file sits at max-lines, so each fork hook
// there is one line (BAD-1640), reading the router's own parts by name (type-checked), and four of
// its own type imports come through here:
// - token accounts (BAD-906, BAD-940): a token account reads its value from its command on every
//   launch, in the user's shell env, and never keeps it;
// - the terminal pointer (BAD-1372): plain terminals read a twin of the stock pointer that skips a
//   token account with no login of its own.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import type { ClaudeProfileDescriptor } from '../../claude-accounts/profiles/claude-profile-paths'
import { wslClaudeProfilePointer } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import type { ClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import {
  ClaudeTerminalLoginCache,
  claudeTerminalFollowsAccount,
  claudeTerminalPointerPath
} from '../claude-terminal-route/claude-terminal-route'
import { claudeTokenEnvPatch } from './claude-token-env'
import { runClaudeTokenCommand, type ClaudeTokenCommandResult } from './claude-token-command'

import { claudeTokenUsageMarker } from './claude-token-usage'
import { claudeHostLaunchPreparation } from '../../claude-accounts/profiles/routing/claude-account-usage-preparation'

export type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
export type { ClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
export type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
export type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** BAD-906: run a token account's command in the user's shell env; never keeps the value. */
export async function forkRunTokenCommand(
  router: ClaudeProfileRouter,
  command: string
): Promise<ClaudeTokenCommandResult> {
  await router['envReady']
  return runClaudeTokenCommand(command, router['env'])
}

/** BAD-906: a token account reads its value from its command on every launch. */
export async function forkTokenEnvPatch(
  router: ClaudeProfileRouter,
  accountId: string
): Promise<ClaudeEnvPatch> {
  const account = router.savedAccount(accountId)
  if (!account?.tokenAuth) {
    return {}
  }
  await router['envReady']
  return claudeTokenEnvPatch(account, router['env'])
}

/** BAD-940: the token env of the token account whose folder is `home`; empty for any other folder. */
export async function forkTokenEnvPatchForHome(
  router: ClaudeProfileRouter,
  home: string
): Promise<ClaudeEnvPatch> {
  const account = router['args']
    .getSettings()
    .claudeManagedAccounts.find(
      (candidate) => candidate.tokenAuth && router.accountHome(candidate.id) === home
    )
  return account ? router.tokenEnvPatch(account.id) : {}
}

/** BAD-906: the launch's preparation with the token account's value, when it has one. */
export async function forkWithTokenEnv(
  router: ClaudeProfileRouter,
  preparation: ClaudeRuntimeAuthPreparation,
  accountId: string
): Promise<ClaudeRuntimeAuthPreparation> {
  const token = await router.tokenEnvPatch(accountId)
  return token.CLAUDE_CODE_OAUTH_TOKEN || token.ANTHROPIC_API_KEY
    ? { ...preparation, envPatch: { ...preparation.envPatch, ...token } }
    : preparation
}

/** BAD-906: the launch preparation, then a token account's usage marker. */
export function forkWithUsageMarker(
  router: ClaudeProfileRouter,
  profile: ClaudeProfileDescriptor | null,
  preparation: ClaudeRuntimeAuthPreparation
): ClaudeRuntimeAuthPreparation {
  return {
    ...preparation,
    ...(profile ? claudeTokenUsageMarker(router.savedAccount(profile.accountId)) : {})
  }
}

/** BAD-906: upstream's host launch preparation (`claudeHostLaunchPreparation`, v1.4.304) for the
 *  routed account, then a token account's usage marker. */
export function forkHostLaunchPreparation(
  router: ClaudeProfileRouter
): ClaudeRuntimeAuthPreparation {
  const profile = router['routedProfile']()
  return forkWithUsageMarker(router, profile, claudeHostLaunchPreparation(router, profile))
}

/** BAD-1372: the terminal pointer, its login cache and the account it routes to. */
export class ForkTerminalRoute {
  constructor(private readonly router: ClaudeProfileRouter) {}

  private readonly logins = new ClaudeTerminalLoginCache(() => {
    try {
      this.router['writePointer']()
    } catch (error) {
      console.warn('[claude-profile] Could not update the Claude terminal pointer:', error)
    }
  })

  /** Plain terminals read this one. */
  get pointerPath(): string {
    return claudeTerminalPointerPath(this.router.pointerPath)
  }

  /** The WSL guest's terminal pointer, home-relative. */
  wslPointer(dataRoot: string): string {
    return `~/${claudeTerminalPointerPath(wslClaudeProfilePointer(dataRoot))}`
  }

  /** The routed account when a plain terminal's `claude` would really sign in there. */
  profile(): ClaudeProfileDescriptor | null {
    const profile = this.router['routedProfile']()
    return profile &&
      claudeTerminalFollowsAccount(this.router.savedAccount(profile.accountId), () =>
        this.logins.loggedIn(profile.home)
      )
      ? profile
      : null
  }

  /** After the stock pointer: removes the terminal one (no managed accounts) or writes it when it
   *  changed. Returns `written`, the stock pointer's answer. */
  write(written: boolean): boolean {
    const path = this.pointerPath
    if (!written) {
      rmSync(path, { force: true })
      return written
    }
    const home = this.profile()?.home ?? ''
    // Avoid rewriting the pointer on every launch.
    if (!existsSync(path) || readFileSync(path, 'utf8') !== home) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeFileAtomically(path, home, { mode: 0o600 })
    }
    return written
  }

  /** A terminal's config folder: the account's only when a typed `claude` signs in there (not a
   *  token account). */
  configDir(): ClaudeEnvPatch {
    const home = this.router.routedHome()
    return home && this.profile()
      ? { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home }
      : {}
  }
}
