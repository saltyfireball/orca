// BAD-1872: the read-only mark of a Claude chat's MCP tool, from its live connection's tool index,
// handed to the launch's permission handlers for Plan entered from Full access.
import type { ClaudeMcpControls } from '../../claude/sdk-transport/claude-agent-sdk-control-requests'
import { claudeMcpToolIndex } from '../../claude/structured/mcp-apps/claude-mcp-tool-index'
import { claudeLaunchPermissions } from '../../claude/structured/permissions/claude-structured-inbound-control'

type Attempt = { connection?: { mcp?: ClaudeMcpControls; closed?: boolean } | null }

/** The server of a tool its server marks read-only (BAD-1968 asks per server); null when the
 *  connection is gone, the tool is not listed or its server does not mark it. */
export function forkClaudeMcpReadOnlyServer(
  attempt: Attempt
): (toolName: string) => Promise<string | null> {
  return async (toolName) => {
    const connection = attempt.connection
    if (!connection?.mcp || connection.closed) {
      return null
    }
    const entry = await claudeMcpToolIndex(connection.mcp).lookup(toolName, true)
    return entry?.readOnly === true ? entry.server : null
  }
}

/** claudeLaunchPermissions for the acquisition `attempt`, whose connection is read at each request. */
export function forkPlanPermissions(
  attempt: Attempt,
  deps: Parameters<typeof claudeLaunchPermissions>[0],
  ...rest: Parameters<typeof claudeLaunchPermissions> extends [unknown, ...infer R] ? R : never
): ReturnType<typeof claudeLaunchPermissions> {
  return claudeLaunchPermissions(
    { ...deps, mcpToolReadOnlyServer: forkClaudeMcpReadOnlyServer(attempt) },
    ...rest
  )
}
