// FORK.md "MCP profiles": which kind of launch created a chat, and the profile asked for. The
// dispatcher runs the launch methods inside a scope (one hook), the automation launcher runs its
// launch inside a background scope (one hook), and chat creation notes the scope it ran in (one
// hook). The chat is created inside the method's awaited chain, so the scope is still current.
import { AsyncLocalStorage } from 'node:async_hooks'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import {
  FORK_MCP_PROFILE_ALL,
  FORK_MCP_PROFILE_CHAT_AGENTS,
  FORK_MCP_PROFILE_PARAM,
  type ForkMcpLaunchKind
} from '../../../shared/fork/mcp-profiles'

export type ForkMcpLaunchScope = { kind: ForkMcpLaunchKind; profile?: string }

const scope = new AsyncLocalStorage<ForkMcpLaunchScope>()

/** Methods that create chats, and the kind of launch each one is. */
const LAUNCH_METHODS: Readonly<Record<string, ForkMcpLaunchKind>> = {
  'agent.launch': 'interactive',
  'agent.launchReplay': 'interactive',
  'worktree.create': 'interactive',
  'orchestration.workerStart': 'worker'
}

export function forkMcpLaunchKindOfMethod(method: string): ForkMcpLaunchKind | undefined {
  return Object.hasOwn(LAUNCH_METHODS, method) ? LAUNCH_METHODS[method] : undefined
}

export function currentForkMcpLaunchScope(): ForkMcpLaunchScope | undefined {
  return scope.getStore()
}

/** Reads the CLI's profile param from the raw request; the method's own schema drops it. */
export function forkMcpProfileParamOf(rawParams: unknown): string | undefined {
  if (!rawParams || typeof rawParams !== 'object') {
    return undefined
  }
  const value = (rawParams as Record<string, unknown>)[FORK_MCP_PROFILE_PARAM]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Runs `run` in the scope for `kind`. A launch nested in another keeps the outer kind (a worker
 * start that goes through agent.launch is still a worker) and the outer profile unless it names
 * its own.
 */
export function runInForkMcpLaunchScope<T>(next: ForkMcpLaunchScope, run: () => T): T {
  const outer = scope.getStore()
  const merged: ForkMcpLaunchScope = outer
    ? {
        kind: outer.kind,
        ...((next.profile ?? outer.profile) ? { profile: next.profile ?? outer.profile } : {})
      }
    : next
  return scope.run(merged, run)
}

let profileCheck: ((name: string) => boolean) | null = null

/** Set by the service at install; without it a named profile is refused (BAD-741). */
export function setForkMcpProfileCheck(check: ((name: string) => boolean) | null): void {
  profileCheck = check
}

/** Where a launch runs: a chat, a terminal (TUI), or not known yet at the call. */
export type ForkMcpLaunchSurface = 'chat' | 'terminal'

/** Why `agent` cannot take an MCP profile on `surface`; null when it can. */
export function forkMcpProfileRefusal(
  agent: string,
  surface?: ForkMcpLaunchSurface
): string | null {
  if (surface === 'terminal' && agent !== 'claude') {
    return `a ${agent} terminal loads its own MCP config, and only a Claude terminal takes one; start ${agent} as a chat`
  }
  if (!FORK_MCP_PROFILE_CHAT_AGENTS.includes(agent)) {
    return `${agent} loads its own MCP config beside Orca's, which Orca cannot narrow`
  }
  return null
}

/**
 * BAD-741, BAD-1228: an MCP profile narrows Claude, Codex chats and ACP agents that load only Orca's
 * servers. A launch elsewhere that names one is refused with the reason instead of running with
 * every server. `refusedBecause` says where an implicit profile came from.
 */
export function assertForkMcpProfileApplies(
  profile: string | undefined,
  where: { agent?: string; surface?: ForkMcpLaunchSurface },
  refusedBecause = ''
): void {
  if (!profile || profile === FORK_MCP_PROFILE_ALL || !where.agent) {
    return
  }
  const why = forkMcpProfileRefusal(where.agent, where.surface)
  if (why) {
    throw new InvalidArgumentError(
      `${refusedBecause}MCP profile "${profile}" cannot apply: ${why}. Start it without the MCP profile (or with --mcp-profile all). Nothing was started.`
    )
  }
}

/**
 * BAD-741: a worker start that reuses an existing terminal launches nothing, so an MCP profile it
 * names (or a Task's stored one) would be dropped; it is refused before anything is created.
 */
export function assertForkMcpProfileNotForExistingTerminal(
  profile: string | undefined,
  terminal: string | undefined
): void {
  if (profile && profile !== FORK_MCP_PROFILE_ALL && terminal) {
    throw new InvalidArgumentError(
      `MCP profile "${profile}" cannot apply to --terminal: that agent is already running. Start a new worker instead. Nothing was started.`
    )
  }
}

/** Refuses an MCP profile this host does not have, before anything starts. */
export function assertForkMcpProfileKnown(profile: string, refusedBecause = ''): void {
  if (!profileCheck && profile !== FORK_MCP_PROFILE_ALL) {
    // BAD-741: a host that has not loaded MCP profiles (headless orcad) would drop it.
    throw new InvalidArgumentError(
      `${refusedBecause}MCP profiles are not loaded on this computer, so MCP profile "${profile}" cannot apply. Start it without the MCP profile. Nothing was started.`
    )
  }
  if (profileCheck && !profileCheck(profile)) {
    throw new InvalidArgumentError(
      `${refusedBecause}Unknown MCP profile "${profile}". See \`orca mcp-profile list\` for this host's profiles.`
    )
  }
}
