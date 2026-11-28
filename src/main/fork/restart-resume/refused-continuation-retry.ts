// BAD-996 (FORK.md): a start's automatic continuation that the provider refused is tried once more.
// The refusal that matters most is a surviving provider launched otherwise: it is stopped, and its
// chat's first start fails while it stops, so a worker the quit cut would be left idle.
import { chatSurviveClaimStoppedWithin } from '../chat-survive/chat-survive-claims'
import { STRUCTURED_AGENT_SESSION_RESUME_NOT_ELIGIBLE } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-runner'
import { RESTART_CONTINUATION_SUPERSEDED } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation'

/** The stopping provider's end is awaited this long before the retry; it then goes ahead either way. */
export const REFUSED_RETRY_STOP_WAIT_MS = 15_000

/** Nothing was refused that a second start could change: a person or a newer message moved on, or
 *  another action already holds the chat. */
const NOT_RETRIED = new Set([
  STRUCTURED_AGENT_SESSION_RESUME_NOT_ELIGIBLE,
  RESTART_CONTINUATION_SUPERSEDED,
  'agent_session_resume_already_in_progress'
])

type Outcome = { sessionId: string; outcome: string; reason?: string }
type Answer = { resumed: Outcome[]; continued: Outcome[] }

export function refusedContinuationIds(answer: Pick<Answer, 'continued'>): string[] {
  return answer.continued.flatMap((outcome) =>
    outcome.outcome === 'refused' && !NOT_RETRIED.has(outcome.reason ?? '')
      ? [outcome.sessionId]
      : []
  )
}

/**
 * Retries the refused chats once, as a named action (which also reopens a filed failure) after any
 * provider the refusal stopped is gone. A refusal sent nothing, so no chat gets the message twice,
 * and the retry's own refusal is final: it is never retried again.
 */
export async function retryRefusedContinuations<A extends Answer>(
  first: A,
  retry: (sessionIds: string[]) => Promise<A>
): Promise<A> {
  const refused = refusedContinuationIds(first)
  if (refused.length === 0) {
    return first
  }
  await Promise.all(
    refused.map((sessionId) => chatSurviveClaimStoppedWithin(sessionId, REFUSED_RETRY_STOP_WAIT_MS))
  )
  const again = await retry(refused).catch((error: unknown) => {
    console.warn('[fork-restart-retry] retrying refused continuations failed', error)
    return null
  })
  if (!again) {
    return first
  }
  const retried = new Set(refused)
  const kept = <T extends Outcome>(rows: T[]) => rows.filter((row) => !retried.has(row.sessionId))
  const second = <T extends Outcome>(rows: T[]) => rows.filter((row) => retried.has(row.sessionId))
  return {
    ...first,
    resumed: [...kept(first.resumed), ...second(again.resumed)],
    continued: [...kept(first.continued), ...second(again.continued)]
  }
}
