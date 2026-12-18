// BAD-1872 (FORK.md "Plan entered from Full access asks before a tool that can write"): Orca kept
// answering allow to Claude's permission requests in Plan entered from Full access, MCP tools
// included, so a tool that writes outside the project ran while the person believed the agent only
// planned. In Plan, Orca now allows a request only for a tool known to be read-only: Claude's own
// readers, or an MCP tool its server marks read-only. Any other goes to the person's card. The
// server's mark is its own word, so it lowers noise and is no boundary.
// BAD-1922: WebFetch and WebSearch read nothing local but send a URL or a query out, which can carry
// the repository's secrets, so they ask too; WebFetch goes unasked only to a host the owner listed.
// BAD-1968: a read-only MCP tool can fetch or search too, so it goes unasked only on a server the
// owner lists as local; any other server's read-only tool asks once, and a yes covers that server's
// read-only tools for the rest of the chat.
import {
  forkPlanModeLocalMcpServers,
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

// The servers whose read-only tools the person allowed, by Orca chat; a chat id is never reused.
const allowedServersByChat = new Map<string, Set<string>>()
const MAX_CHATS = 512

/** Allow at once, or show the person's card; `answered` takes the person's answer to that card. */
export type ForkPlanModeDecision =
  | { allow: true }
  | { allow: false; answered?: (allowed: boolean) => void }

const ALLOW: ForkPlanModeDecision = { allow: true }
const ASK: ForkPlanModeDecision = { allow: false }

/** Whether Full access may answer this request in Plan. `mcpReadOnlyServer` names the server of an
 *  `mcp__` tool its server marks read-only, else null (an unknown tool, a failed read, no mark).
 *  WebFetch goes only to a host of `forkPlanModeWebHosts`; a read-only MCP tool only on a server of
 *  `forkPlanModeLocalMcpServers` or one the person allowed earlier in chat `sessionId`. Settings are
 *  read from the saved settings each time. */
export async function forkPlanModeDecision(
  sessionId: string,
  toolName: string,
  mcpReadOnlyServer: ((toolName: string) => Promise<string | null>) | undefined,
  input?: Record<string, unknown>,
  settings: () => unknown = currentForkCloudSettings
): Promise<ForkPlanModeDecision> {
  if (READ_ONLY_BUILTIN_TOOLS.has(toolName)) {
    return ALLOW
  }
  if (toolName === 'WebFetch') {
    return forkPlanModeWebFetchListed(input?.url, forkPlanModeWebHosts(settings())) ? ALLOW : ASK
  }
  if (!toolName.startsWith(MCP_TOOL_PREFIX) || !mcpReadOnlyServer) {
    return ASK
  }
  const server = await mcpReadOnlyServer(toolName).catch(() => null)
  if (server === null) {
    return ASK
  }
  if (
    forkPlanModeLocalMcpServers(settings()).includes(server) ||
    allowedServersByChat.get(sessionId)?.has(server)
  ) {
    return ALLOW
  }
  return {
    allow: false,
    answered: (allowed) => {
      if (!allowed) {
        return
      }
      let servers = allowedServersByChat.get(sessionId)
      if (!servers) {
        if (allowedServersByChat.size >= MAX_CHATS) {
          allowedServersByChat.delete(allowedServersByChat.keys().next().value!)
        }
        servers = new Set()
        allowedServersByChat.set(sessionId, servers)
      }
      servers.add(server)
    }
  }
}
