// Fork hooks for runtime-agent-terminal-startup.ts (FORK.md "Agent profiles", "MCP profiles",
// BAD-741). That upstream file sits at max-lines, so both hooks come through one import line and the
// MCP hook takes the startup's own arguments in one call (BAD-1640).
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  agentLaunchQuotingShell,
  type AgentLaunchRuntime
} from '../../shared/agent-launch/startup/agent-launch-runtime'
import type { AgentLaunchPreferences } from '../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { SessionOptionValue } from '../../shared/native-chat/input/native-chat-session-options'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { TerminalCreateOptions } from '../runtime/terminal/launch/terminal-create-options'
import type { TerminalWorkspaceLaunchScope } from '../runtime/orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { forkMcpTerminalLaunch } from './mcp-profiles/mcp-terminal-launch'
import { limitBareAgentLaunch } from './starter-permission/starter-permission-scope'

export { forkAgentProfileTerminalLaunch } from './agent-profiles/agent-profile-launch-apply'
// Upstream's own, re-exported so runtime-agent-terminal-startup.ts keeps it on its fork import line.
export {
  isQoderLaunchAgent,
  resolveQoderTerminalCommand
} from '../runtime/terminal/launch/qoder-terminal-command-resolution'

type PlanHost = {
  toSessionOptions: (
    preferences: AgentLaunchPreferences | undefined
  ) => Record<string, SessionOptionValue> | undefined
}

/** A Claude terminal with an MCP profile loads only its servers. Before that (BAD-2266) an agent named
 *  only by its bare command is held to the calling chat's mode. */
export function forkMcpTerminal(
  workspace: TerminalWorkspaceLaunchScope,
  opts: TerminalCreateOptions,
  agent: TuiAgent,
  settings: ReturnType<RuntimeStore['getSettings']>,
  runtime: AgentLaunchRuntime,
  host: PlanHost,
  sessionOptions: Readonly<Record<string, SessionOptionValue>> | undefined
): Promise<TerminalCreateOptions> {
  opts = limitBareAgentLaunch(opts, agent)
  return forkMcpTerminalLaunch(opts, agent, {
    workspace,
    wslDistro: runtime.pty.terminalWindowsWslDistro,
    shell: agentLaunchQuotingShell(runtime),
    settings,
    sessionOptions: sessionOptions ?? host.toSessionOptions(opts.launchPreferences)
  })
}
