// Whether nobody is there to answer for the chat or terminal behind a browser call (BAD-2240, BAD-2298).
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { forkChatTurnStartedByPerson } from '../computer-foreground/chat-turn-starter'
import type { BrowserCallAsker } from './browser-call-asker'
import { forkTerminalRunUnattended } from './unattended-terminal-run'

export async function forkBrowserAskerUnattended({
  ctx,
  chat,
  terminalHandle,
  pty,
  statedUnattended
}: BrowserCallAsker): Promise<boolean> {
  if (statedUnattended !== undefined) {
    return statedUnattended
  }
  if (chat) {
    const host = getStructuredAgentSessionHost()
    return host !== null && (await forkChatTurnStartedByPerson(host, chat)) === false
  }
  return (
    (terminalHandle !== undefined &&
      ctx.runtime.parts.orchestration
        .getOrchestrationDb()
        .dispatchLookup.getActiveDispatchForTerminal(terminalHandle) !== undefined) ||
    (pty !== undefined && forkTerminalRunUnattended(ctx, pty))
  )
}
