// Fork (BAD-1789, FORK.md "iMessage self-chat is not a person's channel"). Upstream's iMessage
// connector reads the owner's Messages self-chat and takes every message in it as the owner's: it
// starts a bot turn, and `1 CODE` / `2 CODE` answers a pending approval. A message this Mac sends to
// itself looks the same in chat.db whoever sent it, and Orca holds the Messages automation right (it
// sends its replies with osascript), so a process an agent started can write into the self-chat as
// the person. The fork takes from the connector only a sender such a process cannot produce: the
// owner's own address writing to a dedicated account (an incoming message from another Apple ID).
// In self-chat mode a message starts no turn and answers no prompt (Stop still goes), and no
// prompt with its code is posted there; an approval is answered in Orca, on a phone or a paired
// window, as any other. Message bodies and codes are never logged.

/** Whether the connector's messages can be a person's: only a dedicated account's are. */
export function forkIMessageTakesPerson(dedicated: boolean): boolean {
  return dedicated
}

/** True when a self-chat message would start a turn or answer a prompt: it is refused and logged. */
export function forkIMessageSelfChatRefuses(dedicated: boolean, what: 'answer' | 'turn'): boolean {
  if (forkIMessageTakesPerson(dedicated)) {
    return false
  }
  console.warn('[fork-imessage] a self-chat message is not taken as the owner', { what })
  return true
}

/**
 * Fork switch: packaged fork builds keep the connector off whatever upstream's own switch says,
 * until a merge that lifts it has checked the self-chat rule above (FORK.md).
 */
export function forkIMessageConnectorHeld(isPackaged: boolean): boolean {
  return isPackaged
}
