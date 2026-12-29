// BAD-2165 (FORK.md "A waiting message is checked again before its turn"): the one check a waiting
// message gets as it is handed to the agent. A member a Telegram or Lark bot let ask, or a teammate it
// was shared with, may have been removed since; the owner's messages always go.
// Keep electron out of this file: orcad loads it.
import { forkShownText } from '#shared/fork/question-visible-text'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentSessionFailureWordsContext
} from '#shared/agent-session/failures/agent-session-failure-words'
import type { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type {
  BotShareCallerScope,
  RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { forkMessageShares, type ForkMessageShares } from './message-shares'
import type { ForkAccessBot, ForkSentBody } from './removed-sender'

type SenderCheck = (
  bots: readonly ForkAccessBot[],
  body: ForkSentBody,
  workspaceId: string | undefined
) => Promise<string | null>

let host: { bots: () => readonly ForkAccessBot[]; check: SenderCheck } | null = null

/** The host's saved bots, read at each check, and the lookup. Handed in, not imported: this file is in
 *  the journal's workers too, whose bundles have a size limit. */
export function setForkQueuedSenderAccess(next: typeof host): void {
  host = next
}

/** The share a teammate's call came through, kept with their message: their device's row is gone by
 *  the time a removed teammate's message is asked about. */
export function forkSharesOf(scope: RpcCallerScope | undefined): ForkMessageShares {
  const share: BotShareCallerScope | null = scope?.kind === 'bot-share' ? scope : null
  if (!share || share.viewedBy === 'owner') {
    return {}
  }
  const accountId = share.viewedBy?.accountId ?? share.accountId
  return { shares: [{ botId: share.botId, accountId }] }
}

/** The name of a sender who may no longer ask the bot, or null while everyone who sent it may. */
export async function forkRemovedSender(
  body: ForkSentBody,
  workspaceId: string | undefined
): Promise<string | null> {
  const fromOthers = body.asker || forkMessageShares(body.typedBy).length > 0
  return host && fromOthers ? host.check(host.bots(), body, workspaceId) : null
}

/** Refuses a waiting message as its turn comes when its sender has lost the bot; the chat keeps it,
 *  unsent, with the reason. */
export async function forkAssertSenderMayAsk(
  journal: Pick<SqlAgentSessionJournal, 'reads'>,
  clientMessageId: string,
  workspaceId: string | undefined,
  words: () => Promise<AgentSessionFailureWordsContext>
): Promise<void> {
  const body = await journal.reads.itemBody(agentJournalSubmissionKey(clientMessageId))
  const name = body?.kind === 'message' ? await forkRemovedSender(body, workspaceId) : null
  if (name === null) {
    return
  }
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('providerRejected', {
        neverReachedAgent: true,
        detail: {
          audience: 'person',
          text: `${forkShownText(name)} no longer has access to this bot, so it was not sent`
        }
      }),
      { ...(await words()), surface: 'rejection' }
    )
  })
}
