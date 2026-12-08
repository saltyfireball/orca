// BAD-1591 (FORK.md "Auto-close finished bot chats"): upstream's closer of finished bot side chats
// (bot-finished-chat-close.ts, v1.4.299) follows the fork's auto-close rule. With
// forkBotChatAutoClose off it closes nothing; on, it waits the fork's grace after the chat's last
// activity (and asks again once the grace is over), leaves a chat the owner typed into within the
// idle window open, and a chat it closed leaves its Home Chat row and joins the record mail
// reopens a closed chat from.
import {
  forkBotChatAutoCloseEnabled,
  forkBotChatAutoCloseGraceMs,
  forkBotChatAutoCloseIdleMs,
  forkBotChatClosedNote,
  forkBotChatCardKey,
  forkBotChatOutcome,
  forkOwnerTypedAt
} from '../../../shared/fork/bot-chat-auto-close'
import type { AgentSessionLastTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import { writeInChat } from '../../bots/bot-chat-status-line'
import { rememberAutoClosedChat } from './bot-chat-auto-closed-registry'

type ChatRecord = {
  lastTurn?: AgentSessionLastTurn
  createdAt: number
  conversationName?: string
}

type SettingsRuntime = { requireStore?: () => { getSettings: () => unknown } }

export type ForkFinishedChatHold =
  | { hold: 'off' }
  | { hold: 'owner-typed' }
  | { hold: 'grace'; retryInMs: number }

let clock: () => number = () => Date.now()

/** Tests: the time the rule reads. */
export function setForkFinishedChatCloseClockForTests(now: (() => number) | null): void {
  clock = now ?? (() => Date.now())
}

function settingsOf(runtime: SettingsRuntime): unknown {
  try {
    return runtime.requireStore?.().getSettings()
  } catch {
    return undefined
  }
}

/** Why upstream's closer must leave this chat open now, or null when the fork's rule lets it close. */
export function forkFinishedChatCloseHold(
  settings: unknown,
  record: ChatRecord,
  now: number
): ForkFinishedChatHold | null {
  if (!forkBotChatAutoCloseEnabled(settings)) {
    return { hold: 'off' }
  }
  const typed = forkOwnerTypedAt(record.lastTurn, record.createdAt)
  if (typed !== null && now - typed < forkBotChatAutoCloseIdleMs(settings)) {
    return { hold: 'owner-typed' }
  }
  const quiet = now - (record.lastTurn?.at ?? record.createdAt)
  const grace = forkBotChatAutoCloseGraceMs(settings)
  return quiet < grace ? { hold: 'grace', retryInMs: grace - quiet } : null
}

const retries = new Map<string, ReturnType<typeof setTimeout>>()

/** Hook (bot-finished-chat-close.ts): true when the fork's rule holds the close. A chat held for the
 *  grace is asked again once it is over. */
export function forkHoldsFinishedChatClose(
  runtime: SettingsRuntime,
  sessionId: string,
  record: ChatRecord,
  again: () => Promise<unknown>
): boolean {
  const hold = forkFinishedChatCloseHold(settingsOf(runtime), record, clock())
  if (!hold) {
    return false
  }
  if (hold.hold === 'grace' && !retries.has(sessionId)) {
    const timer = setTimeout(() => {
      retries.delete(sessionId)
      void again().catch((error: unknown) =>
        console.warn('[fork bot chat auto-close] could not close a finished side chat', error)
      )
    }, hold.retryInMs + 1_000)
    timer.unref?.()
    retries.set(sessionId, timer)
  }
  return true
}

/** Hook (bot-finished-chat-close.ts): a chat upstream's closer closed leaves the fork's Home Chat row
 *  and joins the auto-closed record, so mail for it reopens it. */
export async function forkFinishedChatClosed(
  bot: { id: string; chatSessionId?: string | null },
  chatId: string,
  record: ChatRecord
): Promise<void> {
  await rememberAutoClosedChat(chatId, bot.id)
  if (!bot.chatSessionId) {
    return
  }
  const title = record.conversationName?.trim() || 'Side chat'
  const reply = record.lastTurn?.reply
  writeInChat(
    bot.chatSessionId,
    {
      kind: 'status',
      text: forkBotChatClosedNote({
        title,
        chatId,
        cardKey: forkBotChatCardKey(title),
        outcome: forkBotChatOutcome(reply),
        ...(reply ? { reply } : {})
      })
    },
    'chat-closed'
  )
}

export function resetForkFinishedChatCloseForTests(): void {
  for (const timer of retries.values()) {
    clearTimeout(timer)
  }
  retries.clear()
  clock = () => Date.now()
}
