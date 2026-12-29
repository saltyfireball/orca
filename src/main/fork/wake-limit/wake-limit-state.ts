// BAD-2210: what the wake limit keeps over a restart, in `fork-wake-limit.json` (mode 0600) with a
// latch beside it as the other guard files: each chat's count, the webhook deliveries held for it,
// and the owner's own limits.
import { join } from 'node:path'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import { WAKE_LIMIT_FILE, WAKE_LIMIT_LATCH_FILE } from '../../../shared/fork/agent-guards-files'
import { WAKE_LIMIT_MAX } from '../../../shared/fork/wake-limit'
import { GuardedStateFile, type GuardedStateNotice } from '../agent-guards/guarded-state-file'

/** A webhook delivery kept for a chat at its limit. */
export type HeldDelivery = {
  /** Also names the file its payload is in, for the fork's own webhooks. */
  id: string
  automationId: string
  /** The fork's webhook listener: the hook's name. Absent for a bot automation's own webhook. */
  hookName?: string
  event?: AutomationRunEvent
}

export type WakeChat = {
  /** Wakes since a person last wrote. */
  count: number
  /** The last one. */
  at: number
  /** Since when something is held; absent while nothing is. */
  heldAt?: number
  /** The owner took its inbox row off. */
  dismissed?: true
  held: HeldDelivery[]
}

export type WakeLimitState = {
  chats: Map<string, WakeChat>
  /** By `default`, `chat:<id>`, `automation:<id>` or `bot:<id>`; 0 is no limit. */
  limits: Map<string, number>
}

const FORGET_MS = 30 * 24 * 60 * 60_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readHeld(value: unknown): HeldDelivery[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is HeldDelivery =>
          isRecord(entry) &&
          typeof entry.id === 'string' &&
          typeof entry.automationId === 'string' &&
          (typeof entry.hookName === 'string' || isRecord(entry.event))
      )
    : []
}

export function parseWakeLimitState(text: string): WakeLimitState {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed)) {
    throw new Error('not a wake limit file')
  }
  const state = emptyWakeLimitState()
  for (const [id, raw] of Object.entries(isRecord(parsed.chats) ? parsed.chats : {})) {
    if (isRecord(raw) && Number.isInteger(raw.count) && Number.isFinite(raw.at)) {
      state.chats.set(id, {
        count: Number(raw.count),
        at: Number(raw.at),
        ...(Number.isFinite(raw.heldAt) ? { heldAt: Number(raw.heldAt) } : {}),
        ...(raw.dismissed === true ? { dismissed: true } : {}),
        held: readHeld(raw.held)
      })
    }
  }
  for (const [key, limit] of Object.entries(isRecord(parsed.limits) ? parsed.limits : {})) {
    if (Number.isInteger(limit) && Number(limit) >= 0 && Number(limit) <= WAKE_LIMIT_MAX) {
      state.limits.set(key, Number(limit))
    }
  }
  return state
}

export function serializeWakeLimitState(state: WakeLimitState): string {
  return `${JSON.stringify(
    {
      version: 1,
      chats: Object.fromEntries(state.chats),
      limits: Object.fromEntries(state.limits)
    },
    null,
    2
  )}\n`
}

export function emptyWakeLimitState(): WakeLimitState {
  return { chats: new Map(), limits: new Map() }
}

/** Chats no wake reached for a month and that hold nothing are forgotten. */
export function pruneWakeLimitState(state: WakeLimitState, now: number): void {
  for (const [id, chat] of state.chats) {
    if (chat.heldAt === undefined && chat.held.length === 0 && now - chat.at > FORGET_MS) {
      state.chats.delete(id)
    }
  }
}

export function wakeLimitFile(
  stateDirectory: string,
  notice: (notice: GuardedStateNotice) => void
): GuardedStateFile<WakeLimitState> {
  return new GuardedStateFile({
    path: join(stateDirectory, WAKE_LIMIT_FILE),
    latchPath: join(stateDirectory, WAKE_LIMIT_LATCH_FILE),
    parse: parseWakeLimitState,
    empty: emptyWakeLimitState,
    notice
  })
}
