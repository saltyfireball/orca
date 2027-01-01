// The agent a bot automation's run in an existing chat starts on (FORK.md, BAD-2359): that chat's own,
// which can differ from the one saved on the automation. Keep electron out.
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { automationHome } from '../../bots/access/bot-conversation-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { resolveLineageRunningSession } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** Null when the chat has no record here: a Home not made yet starts on the bot's agent. */
export async function forkChatRunAgent(
  runtime: OrcaRuntimeService,
  bot: Bot,
  target: AutomationBotTarget
): Promise<string | null> {
  // The first slot after a start can come before any chat was opened.
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  const deps = getStructuredAgentSessionHost()?.deps
  const chat = target.chat?.sessionId ?? botHome(bot, automationHome(runtime, bot, target))
  if (!deps || !chat) {
    return null
  }
  const running = resolveLineageRunningSession({ getRecord: deps.store.getConversation }, chat)
  const record = running.kind === 'unverifiable' ? null : deps.store.getRecord(running.sessionId)
  if (!record) {
    return null
  }
  // As the chat's next message goes: its own pick, else a changed bot default it follows.
  return (
    record.stagedTargetSelection?.agent ??
    deps.resolveDefaultTargetSelection?.(record)?.agent ??
    record.provider
  )
}
