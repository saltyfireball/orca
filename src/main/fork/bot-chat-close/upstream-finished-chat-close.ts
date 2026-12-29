// BAD-1591 (FORK.md "Auto-close finished bot chats"): upstream's closer of finished bot side chats
// (bot-finished-chat-close.ts, v1.4.299) follows the fork's auto-close rule. With
// forkBotChatAutoClose off it closes nothing; on, it waits the fork's grace after the chat's last
// activity (and asks again once the grace is over), leaves a chat the owner typed into within the
// idle window open (BAD-1621: by the owner's last message in its journal, so mail after it does not
// hide it), and a chat it closed leaves its Home Chat row and joins the record mail
// reopens a closed chat from. BAD-1675: the sweep of a deleted bot's chats goes through the same hold.
import {
  forkBotChatAutoCloseEnabled,
  forkBotChatAutoCloseGraceMs,
  forkBotChatAutoCloseIdleMs,
  forkBotChatClosedNote,
  forkBotChatCardKey,
  forkBotChatOutcome,
  forkOwnerTypedAtFrom
} from '../../../shared/fork/bot-chat-auto-close'
import type { AgentSessionLastTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import { writeInChat } from '../../bots/chats/bot-chat-status-line'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { rememberAutoClosedChat } from './bot-chat-auto-closed-registry'

type ChatRecord = {
  lastTurn?: AgentSessionLastTurn
  createdAt: number
  conversationName?: string
}

type SettingsRuntime = { parts: { host: { requireStore?: () => { getSettings: () => unknown } } } }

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
    return runtime.parts.host.requireStore?.().getSettings()
  } catch {
    return undefined
  }
}

/**
 * BAD-1621: when the owner last typed into the chat at or after `sinceMs`, from its journal (null:
 * not in that window), or undefined when the journal cannot be read and the caller falls back to
 * the chat's last turn. Both closers read it, so a mail turn after the owner's line hides nothing.
 */
export async function readForkOwnerTypedAt(
  sessionId: string,
  sinceMs: number
): Promise<number | null | undefined> {
  const journal = getStructuredAgentSessionHost()?.deps.journalDatabase
  if (!journal) {
    return undefined
  }
  try {
    const result = await journal.readers.point({
      sessionId,
      operation: { kind: 'fork-owner-typed-at', sinceMs }
    })
    return result.kind === 'fork-owner-typed-at' ? result.at : undefined
  } catch {
    return undefined
  }
}

/** Why upstream's closer must leave this chat open now, or null when the fork's rule lets it close.
 *  `journalAt` is `readForkOwnerTypedAt`'s answer (undefined: read the chat's last turn instead). */
export function forkFinishedChatCloseHold(
  settings: unknown,
  record: ChatRecord,
  now: number,
  journalAt?: number | null
): ForkFinishedChatHold | null {
  if (!forkBotChatAutoCloseEnabled(settings)) {
    return { hold: 'off' }
  }
  const typed = forkOwnerTypedAtFrom(journalAt, record.lastTurn, record.createdAt)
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
export async function forkHoldsFinishedChatClose(
  runtime: SettingsRuntime,
  sessionId: string,
  record: ChatRecord,
  again: () => Promise<unknown>
): Promise<boolean> {
  const settings = settingsOf(runtime)
  if (!forkBotChatAutoCloseEnabled(settings)) {
    return true
  }
  const now = clock()
  const journalAt = await readForkOwnerTypedAt(
    sessionId,
    now - forkBotChatAutoCloseIdleMs(settings)
  )
  const hold = forkFinishedChatCloseHold(settings, record, now, journalAt)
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

/** Hook (bot-finished-chat-eligibility.ts, BAD-1675): a deleted bot's chat the sweep closed joins the
 *  auto-closed record, so mail for it reopens it. No Home Chat row: the bot and its Home Chat are gone. */
export async function forkDeletedBotChatClosed(chatId: string, record: ChatRecord): Promise<void> {
  await forkFinishedChatClosed({ id: '', chatSessionId: null }, chatId, record)
}

export function resetForkFinishedChatCloseForTests(): void {
  for (const timer of retries.values()) {
    clearTimeout(timer)
  }
  retries.clear()
  clock = () => Date.now()
}
