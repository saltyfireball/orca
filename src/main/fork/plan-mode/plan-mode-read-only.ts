// BAD-1872 (FORK.md "Plan entered from Full access asks before a tool that can write"): Orca kept
// answering allow to Claude's permission requests in Plan entered from Full access, MCP tools
// included, so a tool that writes outside the project ran while the person believed the agent only
// planned. In Plan, Orca now allows a request only for a tool known to be read-only: Claude's own
// readers, or an MCP tool its server marks read-only. Any other goes to the person's card. The
// server's mark is its own word, so it lowers noise and is no boundary.
// BAD-1922: WebFetch and WebSearch read nothing local but send a URL or a query out, which can carry
// the repository's secrets, so they ask too; WebFetch goes unasked only to a host the owner listed.
import {
  forkPlanModeWebFetchListed,
  forkPlanModeWebHosts
} from '../../../shared/fork/plan-mode-web-hosts'
import { currentForkCloudSettings } from '../stably-cloud/stably-cloud-source'

// Claude Code's built-in tools that read and change nothing outside the conversation, and send
// nothing off this computer.
const READ_ONLY_BUILTIN_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'NotebookRead',
  'TodoWrite',
  'ToolSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool'
])

const MCP_TOOL_PREFIX = 'mcp__'

/** Whether Full access may answer this request in Plan. `mcpReadOnly` reads the server's mark for an
 *  `mcp__` tool; an unknown tool, a failed read or an unmarked tool is not read-only. WebFetch goes
 *  only to a host of the owner's `forkPlanModeWebHosts`, read from the saved settings each time. */
export async function forkPlanModeAllowsTool(
  toolName: string,
  mcpReadOnly: ((toolName: string) => Promise<boolean>) | undefined,
  input?: Record<string, unknown>,
  settings: () => unknown = currentForkCloudSettings
): Promise<boolean> {
  if (READ_ONLY_BUILTIN_TOOLS.has(toolName)) {
    return true
  }
  if (toolName === 'WebFetch') {
    return forkPlanModeWebFetchListed(input?.url, forkPlanModeWebHosts(settings()))
  }
  if (!toolName.startsWith(MCP_TOOL_PREFIX) || !mcpReadOnly) {
    return false
  }
  return mcpReadOnly(toolName).catch(() => false)
}
