// Fork (BAD-1316, BAD-2286, FORK.md "A chat's agent is replaced once for a mode"): an agent that is
// outgrown for the very reason the one before it was replaced for was not fixed by a launch, and
// replacing it again only adds a provider handle each time (a Tidy-up restarted its agent 257 times
// in 200 s). A new pick is no repeat: it always takes effect before the next message.
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'

const REPLACED_AGAIN_WINDOW_MS = 60_000
/** Tools Orca wrote again after each launch; past this many in the window it is a loop, not a person. */
const MAX_TOOL_PICKS_IN_WINDOW = 5

export type ReplacementCause = {
  reason: string
  /** What was picked: the mode, account or model a launch should bring. */
  wanted?: string | null
  /** Orca changed the chat's tools after this agent launched. */
  toolsPicked?: boolean
}

/** A session object, held only as an identity key. */
type SessionKey = WeakKey
const lastReplaced = new WeakMap<SessionKey, ReplacementCause & { at: number; times: number }>()

function repeats(session: SessionKey, cause: ReplacementCause, at: number) {
  const last = lastReplaced.get(session)
  return last && last.reason === cause.reason && at - last.at < REPLACED_AGAIN_WINDOW_MS
    ? last
    : undefined
}

export function forkReplacedForThisJustNow(
  session: SessionKey,
  cause: ReplacementCause,
  at: number
): boolean {
  // Upstream 1.4.304: a launch clear replaces the agent once more after the sends queued before it,
  // and each re-arm uses one of those sends up, so it cannot loop.
  const last = cause.reason === 'options-reset' ? undefined : repeats(session, cause, at)
  if (!last || (last.wanted ?? null) !== (cause.wanted ?? null)) {
    return false
  }
  return !cause.toolsPicked || last.times >= MAX_TOOL_PICKS_IN_WINDOW
}

export function forkNoteReplaced(session: SessionKey, cause: ReplacementCause, at: number): void {
  lastReplaced.set(session, { ...cause, at, times: (repeats(session, cause, at)?.times ?? 0) + 1 })
}

/** The running agent matches everything picked, so the next difference is a new pick. */
export function forkReplacementSettled(session: SessionKey): void {
  lastReplaced.delete(session)
}

/** Whether an agent a launch could not bring to `picked` gets no message; one that asks always does. */
export function forkMissesPickedMode(
  running: AgentChatPermissionChoice | undefined,
  picked: AgentChatPermissionChoice
): boolean {
  return picked !== 'full-access' && running !== 'ask' && running !== picked
}
