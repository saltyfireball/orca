// Fork (BAD-1897): the BAD-1789 self-chat rule passed, for an upstream test of upstream's iMessage
// connector alone (`vi.mock('../fork/imessage/imessage-self-chat-person')`); the rule's own test is
// imessage-self-chat-person.test.ts.
export const forkIMessageTakesPerson = (): boolean => true
export const forkIMessageSelfChatRefuses = (): boolean => false
export const forkIMessageConnectorHeld = (): boolean => false
