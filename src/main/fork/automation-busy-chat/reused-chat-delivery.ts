// Fork (BAD-1826, FORK.md "An automation can steer into its chat's running turn"): the delivery a
// run that reuses a chat sends with, and what the run record says happened.
import type { Automation } from '../../../shared/automations/automation-definition'
import type { ForkAutomationChatDelivery } from '../../../shared/fork/automation-busy-chat'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

type SteeringReader = {
  deps: {
    adapter: Pick<StructuredAgentSessionHost['deps']['adapter'], 'steeringMode'>
    agents: Pick<StructuredAgentSessionHost['deps']['agents'], 'capabilities'>
  }
}

export type ForkReusedChatSend = {
  /** Upstream's queue unless the automation steers and the chat's agent takes input mid-turn. */
  delivery: 'queue-if-active' | undefined
  /** The record for the host's admitted answer: a queued card (behind or into the running turn),
   *  else a new turn. */
  outcome: (admitted: unknown) => ForkAutomationChatDelivery
}

/** Whether the chat's agent takes a message into its running turn: its live answer, else its
 *  declared capability. An agent that takes one only by cancelling its prompt (`queue`) is not
 *  steered, so a run never ends the turn it was meant to reach. */
function chatSteers(host: SteeringReader, sessionId: string, provider: string): boolean {
  const mode =
    host.deps.adapter.steeringMode?.(sessionId) ?? host.deps.agents.capabilities(provider)?.steering
  return mode === 'inject'
}

function queuedAnswer(admitted: unknown): boolean {
  return typeof admitted === 'object' && admitted !== null && 'queued' in admitted
}

export function forkReusedChatSend(
  host: SteeringReader,
  automation: Pick<Automation, 'forkBusyChat'>,
  sessionId: string,
  provider: string
): ForkReusedChatSend {
  const wantsSteer = automation.forkBusyChat === 'steer'
  const steers = wantsSteer && chatSteers(host, sessionId, provider)
  return {
    delivery: steers ? undefined : 'queue-if-active',
    outcome: (admitted) =>
      !queuedAnswer(admitted)
        ? 'started'
        : steers
          ? 'steered'
          : wantsSteer
            ? 'queued-cannot-steer'
            : 'queued'
  }
}
