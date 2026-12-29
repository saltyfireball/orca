// BAD-2165: hands the host's bots and the sender lookup to queued-sender-access.ts at startup.
// Keep electron out of this file: orcad loads it.
import { setForkQueuedSenderAccess } from './queued-sender-access'
import type { ForkAccessBot } from './removed-sender'

export function installForkQueuedSenderAccess(bots: (() => readonly ForkAccessBot[]) | null): void {
  setForkQueuedSenderAccess(
    bots && {
      bots,
      check: async (...input) => (await import('./removed-sender')).forkFindRemovedSender(...input)
    }
  )
}
