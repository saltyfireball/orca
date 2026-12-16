// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): the chat a chat wait's create names,
// read by the store's create (kept light: the persistence layer imports it).
import { AsyncLocalStorage } from 'node:async_hooks'

const wakeScope = new AsyncLocalStorage<string>()

/** Runs a create whose new automation wakes `chat` (a chat's wait). */
export function runAsForkChatWaitCreate<T>(chat: string, run: () => T): T {
  return wakeScope.run(chat, run)
}

/** Spread into a new automation: the chat a chat wait's create named, if any. */
export function forkAutomationCreateWakeChat(): { forkWakeChat?: string } {
  const chat = wakeScope.getStore()
  return chat ? { forkWakeChat: chat } : {}
}
