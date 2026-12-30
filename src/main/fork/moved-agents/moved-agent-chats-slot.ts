// Moved agents (FORK.md, BAD-2244): the way to a chat's record. The CLI's hook controls reach the
// command guard, so importing the record store there puts the host runtime in the CLI's project;
// `turn-checkpoint-live.ts` fills this slot when it loads, in the app and the server alike.
export type MovedChatRecord = {
  launchDirectory?: string
  location: { executionHostId: string }
}

type ReadChat = (sessionId: string) => MovedChatRecord | null | undefined

let readChat: ReadChat = () => null

export function setForkMovedChatReader(next: ReadChat): void {
  readChat = next
}

export function forkMovedChatRecord(sessionId: string): MovedChatRecord | null {
  return readChat(sessionId) ?? null
}
