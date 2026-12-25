// FORK.md "MCP profiles": the dispatcher's launch hook. It lives apart from mcp-launch-scope.ts
// because it calls the automation and agent-profile hooks, which read that scope (BAD-1642).
import { withForkAgentProfileLaunchScope } from '../agent-profiles/agent-profile-launch-scope'
import { withForkAutomationMcpProfile } from './mcp-automation-profiles'
import { withForkAutomationBusyChatCreate } from '../automation-busy-chat/automation-busy-chat-write'
import {
  assertForkMcpProfileApplies,
  assertForkMcpProfileKnown,
  assertForkMcpProfileNotForExistingTerminal,
  forkMcpLaunchKindOfMethod,
  forkMcpProfileParamOf,
  runInForkMcpLaunchScope
} from './mcp-launch-scope'

/** The request field naming the agent each launch method starts. */
const AGENT_FIELDS: Readonly<Record<string, string>> = {
  'agent.launch': 'agent',
  'agent.launchReplay': 'agent',
  'worktree.create': 'startupAgent',
  'orchestration.workerStart': 'agent'
}

/**
 * Dispatcher hook: runs a launch method inside its launch scope. An unknown profile name
 * refuses the launch before anything starts. Other methods run untouched.
 */
export function withForkMcpLaunchScope<
  C extends { request: { method: string; params?: unknown }; params?: unknown },
  T
>(call: C, launch: (call: C) => T): T {
  const run = (): T => launch(call)
  if (call.request.method === 'automation.create') {
    // BAD-800: an automation keeps a --profile's MCP profile on its record for every run. Its
    // result is the handler's promise either way, which the dispatcher awaits.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher's `run` is the async method handler, so T is already a promise of the same result.
    // BAD-1826: the create's --busy-chat rides the same hook.
    return withForkAutomationBusyChatCreate(call, () =>
      withForkAutomationMcpProfile(call, run)
    ) as T
  }
  // BAD-741: a --profile launch's own scope (FORK.md "Agent profiles") rides the same hook.
  return withForkAgentProfileLaunchScope(call, () => mcpLaunchScope(call, run))
}

function mcpLaunchScope<T>(
  call: { request: { method: string; params?: unknown } },
  run: () => T
): T {
  const kind = forkMcpLaunchKindOfMethod(call.request.method)
  if (!kind) {
    return run()
  }
  const profile = forkMcpProfileParamOf(call.request.params)
  if (profile) {
    const params: Record<string, unknown> = Object.fromEntries(
      Object.entries(call.request.params ?? {})
    )
    const text = (name: string | undefined): string | undefined => {
      const value = name ? params[name] : undefined
      return typeof value === 'string' && value.trim() ? value.trim() : undefined
    }
    if (call.request.method === 'orchestration.workerStart') {
      assertForkMcpProfileNotForExistingTerminal(profile, text('terminal'))
    }
    // A start placed on a paired server is checked against that server's profiles.
    if (call.request.method !== 'orchestration.workerStart' || !text('on')) {
      assertForkMcpProfileKnown(profile)
    }
    assertForkMcpProfileApplies(profile, {
      agent: text(AGENT_FIELDS[call.request.method]),
      // A new workspace's startup agent is always a terminal.
      ...(call.request.method === 'worktree.create' ? { surface: 'terminal' as const } : {})
    })
  }
  return runInForkMcpLaunchScope({ kind, ...(profile ? { profile } : {}) }, run)
}
