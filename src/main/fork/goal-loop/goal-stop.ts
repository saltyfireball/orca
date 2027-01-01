// Goal loop (BAD-2373, FORK.md "Goal loop"): a person's Stop on a chat pauses its goal until
// `orca goal resume`, a new goal, or the person's own next message. Only a person's Stop: an
// agent's interrupt, a guard, an idle stop and a restart cut a turn too, and pause nothing.
// Keep the loop's own modules out of this file: the chat's cancel method loads it.
import type {
  AgentSessionCancelResult,
  AgentSessionMutationResult
} from '#shared/agent-session/agent-session-wire'
import type { CancelRequest } from '../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-plans'
import type { ForkAgentSendCallerParams } from '#shared/fork/agent-send-caller'
import { forkAgentCaller } from '../agent-send-caller/agent-send-caller'
import type { GateContext } from '../pairing-person/pairing-person-gate'

type StopListener = (sessionId: string, at: number) => void

let listener: StopListener | null = null
/** What the CLI said of its caller, by the cancel it asked for (`orca agent stop`). */
const callers = new WeakMap<object, ForkAgentSendCallerParams>()

export function setForkGoalStopListener(next: StopListener): void {
  listener = next
}

export function forkStopAskedBy<T extends object>(cancel: T, caller: ForkAgentSendCallerParams): T {
  callers.set(cancel, caller)
  return cancel
}

/** Runs the chat's own Stop; one that a person pressed and that cut the turn pauses the goal. */
export async function forkStopPausesGoal(
  ctx: GateContext,
  params: CancelRequest,
  cancel: () => Promise<AgentSessionMutationResult<AgentSessionCancelResult>>
): Promise<AgentSessionMutationResult<AgentSessionCancelResult>> {
  // From the press: a message the person sends while the turn still winds down is a later one.
  const at = Date.now()
  const result = await cancel()
  const wholeTurn = !params.scope && !params.taskId && !params.prompt
  if (
    wholeTurn &&
    result.ok &&
    result.value.cancelled &&
    (await forkAgentCaller(ctx, callers.get(params) ?? {})) === null
  ) {
    listener?.(params.envelope.sessionId, at)
  }
  return result
}

/** A person's stop from a linked chat app. */
export async function forkChatAppStopPausesGoal<T extends { outcome: string }>(
  sessionId: string,
  stop: () => Promise<T>
): Promise<T> {
  const at = Date.now()
  const result = await stop()
  if (result.outcome === 'accepted') {
    listener?.(sessionId, at)
  }
  return result
}
