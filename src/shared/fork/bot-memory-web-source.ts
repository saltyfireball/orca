// BAD-2174 (FORK.md "Web pages in a bot's memory"): a web fetch, a web search or a browser read as a
// source of what a bot saved in that turn, beside the people whose messages started it.
import type { AgentJournalToolCallItem } from '../agent-session/journal/agent-session-journal-types'
import { mcpToolIdentity } from '../native-chat/tools/native-chat-tool-identity'
import { nativeChatToolCategory } from '../native-chat/tools/native-chat-tool-icon'
import { isCommandToolName } from '../native-chat/tools/native-chat-tool-activity'
import { nativeChatFullCommand } from '../native-chat/tools/native-chat-tool-input-text'

const MCP_WEB_TOOL =
  /\b(?:browser|chrome|playwright|puppeteer|firecrawl|web ?fetch|web ?search|search web)\b|^fetch\b/i
const SHELL_FETCH = /(?:^|[\s;&|(])(?:curl|wget)(?:\.exe)?\s/
const WEB_URL = /https?:\/\/[^\s"'`<>\\)]+/i
const LOOPBACK = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/i
/** Of an input, what is read for an address. */
const INPUT_READ = 8_000

function pageUrl(input: unknown): URL | null {
  const text = typeof input === 'string' ? input : (JSON.stringify(input) ?? '')
  const found = WEB_URL.exec(text.slice(0, INPUT_READ))?.[0]
  return found && URL.canParse(found) ? new URL(found) : null
}

/** An address as a label keeps it: no login, query or fragment, any of which can hold a key. */
const shownAddress = (url: URL): string => `${url.origin}${url.pathname}`

/** Where a finished tool call read the web, as a memory label names it; null when it did not. */
export function forkWebMemorySource(
  call: AgentJournalToolCallItem
): { place: string; person?: string; url?: string } | null {
  if (call.state !== 'completed') {
    return null
  }
  const mcp = mcpToolIdentity(call.name, call.mcpIdentity)
  const category = nativeChatToolCategory(call.name, call.mcpIdentity, call.input)
  const command = isCommandToolName(call.name) ? nativeChatFullCommand(call.input) : null
  const fetched = command !== null && SHELL_FETCH.test(command)
  const reads =
    category === 'webSearch' ||
    category === 'browser' ||
    fetched ||
    call.name === 'google_web_search' ||
    (mcp !== null && MCP_WEB_TOOL.test(`${mcp.server} ${mcp.tool}`))
  if (!reads) {
    return null
  }
  const url = pageUrl(command ?? call.input)
  if (url && LOOPBACK.test(url.hostname)) {
    return null
  }
  if (url) {
    return { place: 'a web page', person: url.host, url: shownAddress(url) }
  }
  // A curl whose address is not in the command (a variable, say) still read something.
  return { place: /search/i.test(mcp?.tool ?? call.name) ? 'a web search' : 'a web page' }
}
