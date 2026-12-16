// BAD-1872 (FORK.md "Plan entered from Full access asks before a tool that can write"): Orca kept
// answering allow to Claude's permission requests in Plan entered from Full access, MCP tools
// included, so a tool that writes outside the project ran while the person believed the agent only
// planned. In Plan, Orca now allows a request only for a tool known to be read-only: Claude's own
// readers, or an MCP tool its server marks read-only. Any other goes to the person's card. The
// server's mark is its own word, so it lowers noise and is no boundary.

// Claude Code's built-in tools that read and change nothing outside the conversation.
const READ_ONLY_BUILTIN_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'NotebookRead',
  'WebSearch',
  'WebFetch',
  'TodoWrite',
  'ToolSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool'
])

const MCP_TOOL_PREFIX = 'mcp__'

/** Whether Full access may answer this request in Plan. `mcpReadOnly` reads the server's mark for an
 *  `mcp__` tool; an unknown tool, a failed read or an unmarked tool is not read-only. */
export async function forkPlanModeAllowsTool(
  toolName: string,
  mcpReadOnly: ((toolName: string) => Promise<boolean>) | undefined
): Promise<boolean> {
  if (READ_ONLY_BUILTIN_TOOLS.has(toolName)) {
    return true
  }
  if (!toolName.startsWith(MCP_TOOL_PREFIX) || !mcpReadOnly) {
    return false
  }
  return mcpReadOnly(toolName).catch(() => false)
}
