// BAD-1921 (FORK.md "An MCP server's form in a chat app"): BAD-1864 marks an MCP server's form
// personOnly and refuses the orca CLI's answer, but a bot's chat app answered it through
// answerChatPrompt with no look at the mark or the sender. A local chat app (Telegram, Feishu or
// Lark, iMessage) now carries the mark on its prompt and answers it only for the owner; the cloud
// connectors (Slack, Discord) name no sender, so the form goes to them as one only Orca answers.
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorPrompt } from '../../../shared/connectors/connector-cloud-contract'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'

const LOCAL_APPS: ReadonlySet<string> = new Set(['telegram', 'lark', 'imessage'])

/** The mark the local chat apps read off a pending question. */
export function forkPersonOnlyMark(item: AgentJournalRenderItem): { personOnly?: true } {
  return item.body.kind === 'question' && item.body.personOnly === true ? { personOnly: true } : {}
}

/** A person-only form as the cloud must see it: none of its words, and answerable in Orca alone. */
export function forkPersonOnlyForCloud(prompt: ConnectorPrompt): boolean {
  return prompt.kind === 'question' && prompt.personOnly === true
}

/** Whether a form no button can answer goes to this app without its words: the cloud's apps get none. */
export function forkPersonOnlyWithheld(item: AgentJournalRenderItem, source: string): boolean {
  return forkPersonOnlyMark(item).personOnly === true && !LOCAL_APPS.has(source)
}

/** True when a chat app's answer to this item is refused: a person-only form the owner did not give. */
export function forkPersonOnlyAnswerRefused(
  item: AgentJournalRenderItem,
  byOwner: boolean | undefined
): boolean {
  return forkPersonOnlyMark(item).personOnly === true && byOwner !== true
}

/** A local chat app's tap as the seam takes it: a plain option id, and for a person-only form the
 *  option with whether the app proved the owner tapped it. */
export function forkOwnersAnswer(
  optionId: string,
  personOnly: true | undefined,
  byOwner: boolean
): string | { optionId: string; byOwner: boolean } {
  return personOnly ? { optionId, byOwner } : optionId
}

/** Whether a chat app's answer is the owner's: what the local app proved, and every iMessage answer,
 *  since the iMessage bridge takes rows from the verified owner alone (localSenderRole). */
export function forkAnswerByOwner(key: ConversationKey, byOwner: boolean | undefined): boolean {
  return byOwner === true || key.source === 'imessage'
}
