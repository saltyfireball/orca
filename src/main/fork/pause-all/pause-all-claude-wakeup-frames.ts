// Which prompt a Claude chat is starting (BAD-2158). Claude 2.1.356 leaves the hook's `source` out,
// but says it on the stream just before the hook: a `command_lifecycle` frame `started`, with
// `wakeup_source` when Claude woke itself. Kept per chat while that command runs.
import type { ForkClaudeWakeupKind } from './pause-all-wakeup-hold'

/** Per chat, each command that started and has not ended, and its wakeup kind if it is one. */
const running = new Map<string, Map<string, ForkClaudeWakeupKind | null>>()

const FRAME_WAIT_MS = 250

export function asForkClaudeWakeupKind(value: unknown): ForkClaudeWakeupKind | null {
  return value === 'loop_wakeup' || value === 'schedule_wakeup' ? value : null
}

/** Hook (claude-structured-event-delivery.ts): every frame of a chat, and its end. */
export function forkClaudeCommandFrame(event: {
  type: string
  sessionId: string
  message?: Record<string, unknown>
}): void {
  if (event.type === 'ended' || event.type === 'retiring') {
    running.delete(event.sessionId)
    return
  }
  const frame = event.message
  if (event.type !== 'message' || frame?.type !== 'command_lifecycle') {
    return
  }
  const uuid = frame.command_uuid
  if (typeof uuid !== 'string' || frame.state === 'queued') {
    return
  }
  const chat = running.get(event.sessionId) ?? new Map<string, ForkClaudeWakeupKind | null>()
  if (frame.state === 'started') {
    running.set(event.sessionId, chat.set(uuid, asForkClaudeWakeupKind(frame.wakeup_source)))
  } else if (chat.delete(uuid) && chat.size === 0) {
    running.delete(event.sessionId)
  }
}

/** The wakeup the prompt being submitted is, or null: a message sent with it is never one. */
export async function forkClaudeStartingWakeup(
  sessionId: string
): Promise<ForkClaudeWakeupKind | null> {
  // The frame is on the stream before the hook's question, but may be handled just after it.
  const until = Date.now() + FRAME_WAIT_MS
  await new Promise((resolve) => setImmediate(resolve))
  while (!running.has(sessionId) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const kinds = [...(running.get(sessionId)?.values() ?? [])]
  return kinds.length > 0 && kinds.every((kind) => kind !== null) ? kinds.at(-1)! : null
}

/** Tests. */
export function resetForkClaudeCommandFramesForTests(): void {
  running.clear()
}
