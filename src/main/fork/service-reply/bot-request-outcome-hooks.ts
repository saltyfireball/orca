// Fork hooks for bot-request-outcome.ts, which sits at max-lines (v1.4.305 merge): a service's
// answer view (BAD-1140 service replies), the custom ACP agent's final answer (FORK.md "Custom
// ACP agents"), and one of that file's own imports, through one namespace import.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forkCustomAcpAnswerFromFinal } from '../custom-acp-agents/custom-acp-final-answer'

export { serviceAnswerView } from './service-reply-to'
export { failureNamingHostCap } from '../../runtime/rpc/methods/orchestration/messaging/turn-host-cap-refusal'

/** A turn that ended answers its open requests from a custom ACP agent's final message. */
export async function answerFromFinalIfEnded(
  why: string,
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  requestIds: readonly string[]
): Promise<void> {
  if (why === 'ended') {
    await forkCustomAcpAnswerFromFinal(runtime, sessionId, turnId, requestIds)
  }
}
