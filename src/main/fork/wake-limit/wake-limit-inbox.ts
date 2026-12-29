// BAD-2210: one Decision inbox row per chat the wake limit holds. Continue lets what is held go and
// starts the count again, as a message in the chat does; Dismiss only takes the row off.
import type { ForkIdleRecoveryInboxItem } from '../../../shared/fork/idle-recovery-wire'
import {
  registerForkInboxSource,
  type ForkInboxSource
} from '../idle-recovery/idle-recovery-sources'
import { forkWakeLimits } from './wake-limit'

const ROW_PREFIX = 'wake-limit:'

const amount = (count: number, one: string, many: string): string[] =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]

export function wakeLimitInbox(heldMail: (sessionId: string) => number): ForkInboxSource {
  const idOf = (chatId: string): string | null =>
    chatId.startsWith(ROW_PREFIX) ? chatId.slice(ROW_PREFIX.length) : null
  return {
    id: 'wake-limit',
    items: async () => {
      const limits = forkWakeLimits()
      return [...(limits?.state.chats ?? [])].flatMap(([sessionId, chat]) => {
        if (!limits || chat.heldAt === undefined || chat.dismissed) {
          return []
        }
        const held = [
          ...amount(chat.held.length, 'webhook delivery', 'webhook deliveries'),
          ...amount(heldMail(sessionId), 'message from another agent', 'messages from other agents')
        ]
        const title = limits.title(sessionId)
        return [
          {
            chatId: `${ROW_PREFIX}${sessionId}`,
            kind: 'chat',
            agent: title,
            title: `${title}: held after ${chat.count} wakes with nobody there`,
            workspace: '',
            worktreeId: null,
            verdict: 'waiting_user',
            question: [
              `Webhooks, mail from other agents or its own waits started this chat ${chat.count} times in a row with no message from a person. Further ones are kept, not dropped${held.length > 0 ? `: ${held.join(' and ')} so far` : ''}.`,
              '',
              `Continue, or a message from you in the chat, lets them go and starts the count again. Dismiss only takes this off. For another limit: orca guards wake-limit ${sessionId} <number>, 0 for none.`
            ].join('\n'),
            reason: '',
            since: chat.heldAt,
            wakes: 0,
            wakeAt: null,
            paused: false,
            source: 'wake-limit'
          } satisfies ForkIdleRecoveryInboxItem
        ]
      })
    },
    answer: async (chatId) => {
      const sessionId = idOf(chatId)
      return sessionId !== null && forkWakeLimits()?.release(sessionId) ? 'sent' : null
    },
    dismiss: async (chatId) => {
      const sessionId = idOf(chatId)
      return sessionId !== null && (forkWakeLimits()?.dismiss(sessionId) ?? false)
    }
  }
}

export function installWakeLimitInbox(heldMail: (sessionId: string) => number): void {
  registerForkInboxSource(wakeLimitInbox(heldMail))
}
