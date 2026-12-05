// BAD-1471 (FORK.md "Where work happens"): a worker or chat a phone chat's Markdown names opens the way a
// message's sender does: the chat's host finds the worker by its Dispatch (its chat, or its terminal,
// on a paired server too) or the chat by its Orca session id.
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../src/shared/agent-session/journal/agent-session-message-source'
import { parseOrcaSessionAddress } from '../../../../src/shared/agent-session/identity/orca-session-address'
import {
  forkWorkLinkAddress,
  type ForkWorkLinkTarget
} from '../../../../src/shared/fork/work-place'

/** The sender a work link opens as, and the message source it is read from. */
export function forkWorkLinkSender(
  target: ForkWorkLinkTarget,
  name: string
): { from: AgentMessageSource; sender: AgentMessageSender } {
  const address = forkWorkLinkAddress(target)
  const sender: AgentMessageSender = {
    party: {
      address,
      terminalHandle: null,
      orcaSessionId: target.kind === 'chat' ? parseOrcaSessionAddress(address) : null
    },
    name
  }
  return { from: { kind: 'agent', senders: [sender], orchestration: null }, sender }
}

/** The Markdown opener over a chat's sender opener; null where the screen has none. */
export function forkMarkdownWorkOpen(
  open: ((from: AgentMessageSource, sender: AgentMessageSender) => void) | undefined,
  names: { worker: string; chat: string }
): ((target: ForkWorkLinkTarget) => void) | null {
  if (!open) {
    return null
  }
  return (target) => {
    const { from, sender } = forkWorkLinkSender(
      target,
      target.kind === 'dispatch' ? names.worker : names.chat
    )
    open(from, sender)
  }
}
