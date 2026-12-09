// BAD-975: a chat whose provider this app holds for adoption, or adopted, from its chat-survive
// broker is the same writer that ran before the quit: its open and its attach settle nothing of the
// running turn, so its tool calls end with their results. Kept apart from the adopt code so the
// provider-relay modules that read it stay free of an import cycle.
import type { EventEmitter } from 'node:events'
import { hasChatSurviveClaim } from './chat-survive-claims'

/** The adopted provider child of each chat, while it runs. */
const adoptedChildren = new Map<string, EventEmitter>()
/** Chats this app adopted a provider for; stays true after that provider ends, as upstream's
 *  reattached-from-last-run does. */
const adoptedFromLastRun = new Set<string>()

/** The spawn hook took this chat's claim: its provider is the earlier run's, still running. */
export function noteChatSurviveAdopted(sessionId: string, child: EventEmitter): void {
  adoptedChildren.set(sessionId, child)
  adoptedFromLastRun.add(sessionId)
  child.once('exit', () => {
    if (adoptedChildren.get(sessionId) === child) {
      adoptedChildren.delete(sessionId)
    }
  })
}

/** The earlier run's provider still runs for this chat, held for adoption or adopted. */
export function chatSurviveKeptWriter(sessionId: string): boolean {
  return hasChatSurviveClaim(sessionId) || adoptedChildren.has(sessionId)
}

/** The adopted provider runs; a held claim is not adopted yet. */
export function chatSurviveAdoptedLive(sessionId: string): boolean {
  return adoptedChildren.has(sessionId)
}

/** The last run's writer was kept, not stopped by the quit (upstream's kept-from-last-run). */
export function chatSurviveKeptFromLastRun(sessionId: string): boolean {
  return hasChatSurviveClaim(sessionId) || adoptedFromLastRun.has(sessionId)
}

/** Each open that skipped its recovery for a held claim, with the journal sequence it opened at. */
/** A chat's session object, held only as an identity key. */
type ChatSessionKey = WeakKey
const keptOpens = new WeakMap<ChatSessionKey, number>()

/** The open settled nothing because the claim was held; an adoption that fails settles it later. */
export function noteChatSurviveKeptOpen(
  sessionId: string,
  session: ChatSessionKey,
  openedSince: number
): void {
  if (hasChatSurviveClaim(sessionId)) {
    keptOpens.set(session, openedSince)
  }
}

/** The kept open's journal sequence, once; null when its open was not kept for a claim. */
export function takeChatSurviveKeptOpen(session: ChatSessionKey): number | null {
  const since = keptOpens.get(session)
  keptOpens.delete(session)
  return since ?? null
}

export function resetChatSurviveKeptWriterForTests(): void {
  adoptedChildren.clear()
  adoptedFromLastRun.clear()
}
