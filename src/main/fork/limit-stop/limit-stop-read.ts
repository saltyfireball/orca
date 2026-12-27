// Limit stops (FORK.md, BAD-1266): what a chat stopped at its usage limit shows in `orca bot chats`
// and `orca agent list|show`: the limit in the provider's words, its reset, whether Orca continues
// it, its Claude account and the mail held behind it. Read from the chat's journal, never guessed.
import type { AgentConversationRow } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { BotChatRow } from '../../../shared/bots/chats/bot-chat-row'
import { structuredAgentSessionIdFromTabId } from '../../../shared/agent-session/view/structured-agent-session-tab-id'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { forkChatContinueCommand, type ForkLimitStop } from '../../../shared/fork/limit-stop'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readSavedUsageLimitCut,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  clearedInto,
  readAgentSessionRecordStore
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { claudeAccountMoveService } from '../claude-account-move/claude-account-move-host'

type Host = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

/** The chat's cut as its saved journal stands; null when its last turn did not stop on a limit. */
export async function readLimitStopCut(
  host: Host,
  sessionId: string
): Promise<HostUsageLimitCut | null> {
  return readSavedUsageLimitCut(host.deps.journalDatabase, sessionId).catch(() => null)
}

/** Agent mail and follow-ups waiting in the chat's queue behind its stopped turn. */
export async function readHeldMessageCount(host: Host, sessionId: string): Promise<number> {
  try {
    const cards = await (await host.conversation(sessionId)).journal.queuedMessages.list()
    return cards.filter((card) => card.state === 'waiting').length
  } catch {
    return 0
  }
}

/** The Claude account the chat runs on; null for another agent, or when the host cannot tell. */
export function readLimitStopAccount(host: Host, sessionId: string): ForkLimitStop['account'] {
  if (host.deps.store.getRecord(sessionId)?.provider !== 'claude') {
    return null
  }
  try {
    const found = claudeAccountMoveService().which({ sessionId }).sessions[0]
    return found ? { id: found.accountId, label: found.accountLabel } : null
  } catch {
    return null
  }
}

/** One chat's stop, with `rootId` (the id commands take) in its continue command. */
export async function readForkLimitStop(
  sessionId: string,
  rootId = sessionId
): Promise<ForkLimitStop | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const cut = await readLimitStopCut(host, sessionId)
  if (!cut) {
    return null
  }
  const published = host.usageLimitContinue.readState(sessionId, cut)
  return {
    text: cut.limitText ?? null,
    window: cut.window ?? null,
    resetsAt: cut.resetsAt ?? null,
    continuesAt:
      published?.state === 'scheduled'
        ? (published.retryAt ?? published.continueAt ?? published.resetsAt)
        : null,
    account: readLimitStopAccount(host, sessionId),
    heldMessages: await readHeldMessageCount(host, sessionId),
    continueCommand: forkChatContinueCommand(rootId)
  }
}

async function withStop<T extends object>(
  row: T,
  sessionId: string | null,
  rootId: string | null
): Promise<T & { forkLimitStop?: ForkLimitStop }> {
  const stop = sessionId ? await readForkLimitStop(sessionId, rootId ?? sessionId) : null
  return stop ? { ...row, forkLimitStop: stop } : row
}

/** Hook (agent-conversation-methods.ts): each chat row of this host with its limit stop. */
export async function forkAgentRowsWithLimitStop<T extends AgentConversationRow>(
  rows: T[]
): Promise<T[]> {
  try {
    return await Promise.all(
      rows.map(async (row) =>
        row.kind === 'chat'
          ? withStop(row, structuredAgentSessionIdFromTabId(row.paneKey), row.orcaSessionId)
          : row
      )
    )
  } catch {
    return rows
  }
}

/** Hook (bots-chats.ts): each open bot chat with its limit stop, read on its live session. */
export async function forkBotChatsWithLimitStop(rows: BotChatRow[]): Promise<BotChatRow[]> {
  const store = readAgentSessionRecordStore()
  if (!store) {
    return rows
  }
  try {
    const root = createCanonicalOrcaSessionResolver(store)
    const live = new Map<string, string>()
    for (const record of store.listRecords()) {
      if (clearedInto(record) === null) {
        const id = record.sessionId
        live.set(isOrcaSessionId(id) ? root(id) : id, id)
      }
    }
    return await Promise.all(
      rows.map(async (row) => (row.closed ? row : withStop(row, live.get(row.id) ?? null, row.id)))
    )
  } catch {
    return rows
  }
}
