import {
  LOOK_AROUND_REFUSAL,
  lookAroundOrchestrationAllowed,
  REPLY_ONLY_REFUSAL
} from '../../bots/bot-look-around-policy'
import type { BotLookAroundStore } from '../../bots/look-around/bot-look-around-store'
import { forkRefuseLookAroundProcess } from '../../fork/session-caller/look-around-by-process'
import { InvalidArgumentError, type RpcContext } from './core'

/** Posts whose own handlers don't refuse a look-around run. */
const CONNECTOR_POSTS_REFUSED_HERE: ReadonlySet<string> = new Set([
  'connector.postOwner',
  'connector.reply'
])

/** Fork (BAD-2141): what a look-around run may ask of automations; every other call writes. */
const AUTOMATION_READS: ReadonlySet<string> = new Set([
  'automation.list',
  'automation.show',
  'automation.runs'
])

/** A look-around run may only read: no workers, runs, messages, posts or automations. A tidy-up run calls
 *  nothing: its inputs are all in its prompt. */
export function assertLookAroundMayCall(
  // Runtime test fakes may omit the store.
  runtime: {
    parts?: { bots?: { lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'> } }
  },
  request: { method: string; orchestrationCompatibilityEvidence?: { agentSessionId?: string } },
  pairedDeviceId: string | undefined,
  params?: unknown
): void {
  if (pairedDeviceId !== undefined) {
    return
  }
  const sessionId = request.orchestrationCompatibilityEvidence?.agentSessionId
  const caller =
    typeof params === 'object' && params !== null && 'callerSessionId' in params
      ? params.callerSessionId
      : undefined
  for (const id of [sessionId, caller]) {
    if (typeof id !== 'string' || !id) {
      continue
    }
    if (runtime.parts?.bots?.lookAround?.botOfTidyUp(id)) {
      throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
    }
    if (writes(request.method) && runtime.parts?.bots?.lookAround?.botOfLook(id)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
  }
}

/** Fork (BAD-2141): the same for a run that hid its id, by the process that calls. */
export function refuseLookAroundProcess(
  context: RpcContext,
  method: string
): Promise<void> | undefined {
  return writes(method) ? forkRefuseLookAroundProcess(context, method) : undefined
}

function writes(method: string): boolean {
  return (
    CONNECTOR_POSTS_REFUSED_HERE.has(method) ||
    (method.startsWith('automation.') && !AUTOMATION_READS.has(method)) ||
    (method.startsWith('orchestration.') && !lookAroundOrchestrationAllowed(method))
  )
}
