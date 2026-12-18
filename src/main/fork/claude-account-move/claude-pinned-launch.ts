// SLRM-1503: the stock launch and launch-home reads ask here first. A pinned chat launches under its
// pin; every other chat falls through to the global selection exactly as stock does.
import { stat } from 'node:fs/promises'
import type { ClaudeAccountRecipe } from '../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import {
  agentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { applyClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import {
  claudeSessionAccountPins,
  type ClaudeSessionAccountPins
} from './claude-session-account-pins'
import { pinnedClaudeRoute, type PinnedClaudeRouter } from './claude-pinned-route'

// The Claude agent's account home variable (CLAUDE_STRUCTURED_AGENT's). Named here rather than
// imported: the agent definition reaches the daemon and telemetry, and this file sits in the Claude
// conversation fork worker's closure, which must not pull them into backend startup (v1.4.311 merge).
const CLAUDE_ACCOUNT_HOME = { accountHomeVariable: 'CLAUDE_CONFIG_DIR' } as const

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Stock's System default home (resolveStructuredClaudeAccountHomePath), minus Orca's own folder. */
function systemHome(router: PinnedClaudeRouter, env: Record<string, string | undefined>): string {
  const own = env.CLAUDE_CONFIG_DIR?.trim()
  const injected = own && own === env[CLAUDE_INJECTED_CONFIG_DIR_ENV]?.trim()
  return (!injected && own) || router.systemDefaultHome()
}

/**
 * The launch account of a pinned chat, with `env` set to run it; null for an unpinned chat. The
 * env shape matches the stock router's own launch env, so the chat-survive launch hash of a moved
 * chat differs from the one it ran with before and its old provider is never adopted back.
 */
export async function forkPinnedClaudeLaunchAccount(
  router: PinnedClaudeRouter,
  env: Record<string, string>,
  sessionId: string,
  pins: Pick<ClaudeSessionAccountPins, 'get'> = claudeSessionAccountPins()
): Promise<ClaudeAccountRecipe | null> {
  const pin = pins.get(sessionId)
  const route = pin === undefined ? null : pinnedClaudeRoute(router, pin)
  if (!route) {
    return null
  }
  env[CLAUDE_PROFILE_POINTER_ENV] = router.pointerPath
  if (route.kind === 'system') {
    const home = systemHome(router, env)
    // Only Orca's own injected folder goes; a CLAUDE_CONFIG_DIR the user set stays, as stock keeps it.
    if (env.CLAUDE_CONFIG_DIR && env.CLAUDE_CONFIG_DIR === env[CLAUDE_INJECTED_CONFIG_DIR_ENV]) {
      delete env.CLAUDE_CONFIG_DIR
    }
    delete env[CLAUDE_INJECTED_CONFIG_DIR_ENV]
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  if (!(await isDirectory(route.home))) {
    await router.prepareAccount?.(route.accountId)
  }
  env.CLAUDE_CONFIG_DIR = route.home
  env[CLAUDE_INJECTED_CONFIG_DIR_ENV] = route.home
  // BAD-906: a pinned token account signs in from its command, as a selected one does.
  applyClaudeEnvPatch(env, (await router.tokenEnvPatch?.(route.accountId)) ?? {})
  return { route: 'managed', accountId: route.accountId, home: route.home }
}

/** The stock hook's entry: no router means no accounts, so nothing can be pinned. */
export async function forkPinnedClaudeLaunch(
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome'> | undefined,
  env: Record<string, string>,
  sessionId: string | undefined
): Promise<ClaudeAccountRecipe | null> {
  // Upstream v1.4.314 types the launch's router as only what its own launch reads; a pin needs the
  // whole router, which the installed one is.
  return router && sessionId && isPinnedClaudeRouter(router)
    ? forkPinnedClaudeLaunchAccount(router, env, sessionId)
    : null
}

function isPinnedClaudeRouter(
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome'>
): router is PinnedClaudeRouter {
  return (
    'savedAccount' in router &&
    'coveredBySystemDefault' in router &&
    'accountHome' in router &&
    'pointerPath' in router
  )
}

/** The home a start of this pinned chat would use, read without side effects; null when unpinned. */
export function forkPinnedClaudeAccountHome(
  record: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'>,
  launchEnv: Record<string, string | undefined>,
  router: PinnedClaudeRouter | undefined = getClaudeProfileRouter(),
  pins: Pick<ClaudeSessionAccountPins, 'get'> = claudeSessionAccountPins()
): AgentSessionAccountHome | null {
  // WSL chats route through the distro's own selection; pins are host-only (see FORK.md).
  if (!router || record.provider !== 'claude' || record.location.wslDistro) {
    return null
  }
  const pin = pins.get(record.sessionId)
  const route = pin === undefined ? null : pinnedClaudeRoute(router, pin)
  if (!route) {
    return null
  }
  return agentSessionAccountHome(
    CLAUDE_ACCOUNT_HOME,
    route.kind === 'system' ? systemHome(router, launchEnv) : route.home
  )
}
