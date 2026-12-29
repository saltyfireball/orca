// BAD-1877 hooks in stock files: each hands the agent's own report of its MCP servers to the
// registry (mcp-down-servers.ts), or reads the servers back for `orca agent wait` and a done report.
import type { AgentSessionMcpResult } from '../../../shared/agent-session/options/protocol/agent-session-mcp'
import {
  forkMcpDownSentence,
  forkMcpDownToolsLine,
  type ForkMcpDownServer
} from '../../../shared/fork/mcp-down'
import { forkMcpDownServers, forkMcpStatusSeen } from './mcp-down-servers'
import { forkClaudeOutdatedInit } from '../plan-mode/plan-mode-old-claude'
import { observeClaudeRootInit } from '../../claude/structured/permissions/claude-permission-mode-ladder'

// Upstream's own, re-exported so codex-structured-session-adapter.ts keeps one fork import line.
export { isCodexSessionAuthRetired } from '../../codex/structured/launch/codex-auth-retirement'
export { codexHoldsLiveProviderProcess } from '../../codex/structured/session-lifecycle/codex-live-provider-process'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Hook (claude-structured-session-acquisition.ts, in place of its observeClaudeRootInit call):
 *  the permission mode as before, then the init's list of every MCP server and its version. */
export function forkObserveClaudeRootInit(
  session: Parameters<typeof observeClaudeRootInit>[0],
  init: Parameters<typeof observeClaudeRootInit>[1],
  sessionId: string,
  message: Record<string, unknown>
): void {
  observeClaudeRootInit(session, init)
  forkClaudeMcpInit(sessionId, message)
  forkClaudeOutdatedInit(sessionId, message)
}

/** Claude's root init frame lists every server. */
export function forkClaudeMcpInit(sessionId: string, message: Record<string, unknown>): void {
  const servers = message.mcp_servers
  if (Array.isArray(servers)) {
    const rows = servers.filter(isRecord).map((row) => ({ name: row.name, status: row.status }))
    forkMcpStatusSeen(sessionId, rows, true)
  }
}

const CODEX_MCP_STARTUP_METHOD = 'mcpServer/startupStatus/updated'

/** Hook (codex-structured-session-adapter.ts `emit`): one server's startup state, for the chat's
 *  own thread only; the frame goes on to the journal as before. */
export function forkCodexMcpStartupStatus(
  primaryThreadId: string,
  event: { type: string; sessionId?: string; threadId?: string; method?: string; params?: unknown }
): void {
  const params = event.params
  if (event.type !== 'notification' || event.method !== CODEX_MCP_STARTUP_METHOD) {
    return
  }
  if (!isRecord(params) || !event.sessionId) {
    return
  }
  const thread = typeof params.threadId === 'string' ? params.threadId : event.threadId
  if (thread !== primaryThreadId) {
    return
  }
  forkMcpStatusSeen(event.sessionId, [{ name: params.name, status: params.status }], false)
}

/** Hook (structured-agent-session-mcp.ts): the /mcp panel's list of a running chat, after a
 *  reconnect or a sign-in too. A chat at rest lists servers nothing has started: not a report. */
export function forkMcpPanelServers(
  sessionId: string,
  running: boolean,
  answer: AgentSessionMcpResult
): void {
  if (running && answer.status === 'ok') {
    forkMcpStatusSeen(sessionId, answer.servers, true)
  }
}

/** Hook (agent-conversation-methods.ts): `agent.wait` names the servers the chat runs without. */
export async function forkAgentWaitWithMcpDown<R extends { orcaSessionId?: string }>(
  result: Promise<R>
): Promise<R & { forkMcpDown?: ForkMcpDownServer[] }> {
  const settled = await result
  const down = forkMcpDownServers(settled.orcaSessionId)
  return down.length > 0 ? { ...settled, forkMcpDown: down } : settled
}

/** Hook (send-methods-hooks.ts): a worker's done report names the servers its chat ran without. */
export function forkWorkerDoneMcpDown<P extends { type?: string; body?: string }>(
  params: P,
  sessionId: string | undefined
): P {
  if (params.type !== 'worker_done') {
    return params
  }
  const down = forkMcpDownServers(sessionId)
  if (down.length === 0) {
    return params
  }
  const line = `[Orca] In this worker's chat: ${forkMcpDownSentence(down)} ${forkMcpDownToolsLine(down)}`
  return { ...params, body: params.body ? `${params.body}\n\n${line}` : line }
}
