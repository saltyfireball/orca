// Fork hooks for remote-owned-route.ts, the route of a call about a paired server's worker. That
// upstream file sits at max-lines, so its remote dispatch record and item-mail refusal imports come
// through here with the fork's hooks, one namespace import, and each hook is one call or folds into
// an existing line (BAD-1640).
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { getRemoteOwnedQuestion } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { forkRemoteFollowUps } from './remote-follow-ups/remote-follow-up-hooks'

export {
  getRemoteDispatch,
  recordRemoteAskAnswered
} from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'

export { refuseRemoteItemMail } from '../runtime/orchestration/federation/remote-owned/remote-owned-item-mail'
export { forkServiceMailToRemoteWorker } from './service-reply/service-worker-remote'

/** BAD-1210: a reply to any mail a server's worker sent, not only a question, goes there. */
export function forkQuestion(db: OrchestrationDb, field: string, value: string) {
  return getRemoteOwnedQuestion(db, value) ?? forkRemoteFollowUps.mailSender(db, field, value)
}

/** BAD-1210: notes the follow-ups a forwarded call started; returns the server's answer. */
export function forkForwarded<T>(
  db: OrchestrationDb,
  answer: T,
  values: Record<string, unknown>
): T {
  forkRemoteFollowUps.forwarded(db, answer, values)
  return answer
}
