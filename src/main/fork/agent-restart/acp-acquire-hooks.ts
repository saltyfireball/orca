// Fork hooks for upstream's acp-structured-acquire.ts, which sits at its line budget (v1.4.311
// merge): its upstream `keptAcpStartTime` and (since v1.4.315) `carryOnKeptAcpAgent` imports and the
// fork's launch note come through this one namespace import (BAD-1640's form).
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { noteForkAgentLaunch } from './agent-launch-notes'

export { keptAcpStartTime } from '../../acp/process/acp-kept-agent'
export { carryOnKeptAcpAgent } from '../../acp/session/start/acp-kept-turn'

/** Fork (BAD-1508): what a custom agent started with, so its chat can tell it runs old code. */
export function forkNoteAcpLaunch(
  launch: {
    command: string
    args: readonly string[]
    cwd: string
    env: Readonly<Record<string, string>>
    accountHome?: AgentSessionAccountHome
    launchedAccountHome?: AgentSessionAccountHome
  },
  sessionId: string,
  agent: string,
  pid: number,
  process: { processStartTimeMs: number | null },
  relayed: { reattached?: boolean } | null | undefined
): void {
  void noteForkAgentLaunch({
    ...launch,
    sessionId,
    agent,
    accountHome: launch.accountHome ?? launch.launchedAccountHome,
    pid,
    processStartTimeMs: process.processStartTimeMs,
    reattached: relayed?.reattached === true
  }).catch(() => undefined)
}
