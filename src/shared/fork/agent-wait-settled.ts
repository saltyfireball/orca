// Fork (BAD-1828, FORK.md "orca agent wait --until settled"): the answer of a wait that follows a
// chat past its own turn, to the end of the work the turn started.
import type { AgentWaitResult } from '../agent-conversations/agent-conversation-contracts'

export const FORK_AGENT_WAIT_UNTIL_SETTLED = 'settled' as const
/** A host that answers `until: settled`; an older one drops it and answers the plain wait. */
export const FORK_AGENT_WAIT_SETTLED_RUNTIME_CAPABILITY = 'agent.wait-until-settled.v1' as const

/** Something that still keeps the chat from being settled. */
export type ForkSettleHold =
  | { kind: 'send_turn'; stage: 'queued' | 'submitted' | 'turn_running' }
  | { kind: 'turn_running' }
  | { kind: 'queued_messages'; count: number }
  | { kind: 'background_tasks'; count: number }
  | { kind: 'unread_mail'; mailbox: string }
  | { kind: 'worker_running'; taskId: string; title: string | null; dispatchId: string | null }
  | { kind: 'worker_starting'; taskId: string; title: string | null }
  | { kind: 'task_blocked'; taskId: string; title: string | null }

/** A worker whose Task's latest attempt ended without its report. */
export type ForkLostWorker = {
  taskId: string
  title: string | null
  dispatchId: string
  failure: string | null
}

export type ForkAgentWaitSettledResult =
  | AgentWaitResult
  | { requestId: string; orcaSessionId: string; status: 'settled' }
  | {
      requestId: string
      orcaSessionId: string
      status: 'needs_answer'
      question: { id: string; kind: 'question' | 'permission' }
    }
  | { requestId: string; orcaSessionId: string; status: 'worker_lost'; workers: ForkLostWorker[] }
  | {
      requestId: string
      orcaSessionId: string
      status: 'timed_out'
      stage: 'settling'
      holds: ForkSettleHold[]
    }

function holdLine(hold: ForkSettleHold): string {
  const named = (h: { taskId: string; title: string | null }) =>
    h.title ? `"${h.title}" (${h.taskId})` : h.taskId
  switch (hold.kind) {
    case 'send_turn':
      return `the message's own turn (${hold.stage.replace('_', ' ')})`
    case 'turn_running':
      return 'a turn is running in the chat'
    case 'queued_messages':
      return `${hold.count} message(s) queued in the chat`
    case 'background_tasks':
      return `${hold.count} background task(s) of the chat`
    case 'unread_mail':
      return `unread mail at ${hold.mailbox}`
    case 'worker_running':
      return `worker ${named(hold)} is running`
    case 'worker_starting':
      return `worker ${named(hold)} is starting on a paired server`
    case 'task_blocked':
      return `task ${named(hold)} is blocked`
  }
}

/** The CLI line of a settled wait's answer; null for an answer the plain wait formats. */
export function formatForkAgentWaitSettled(result: ForkAgentWaitSettledResult): string | null {
  switch (result.status) {
    case 'settled':
      return 'settled: the chat, the workers it started and the turns their reports started have all finished.'
    case 'needs_answer':
      return `needs_answer: the chat waits for a person to answer a ${result.question.kind === 'permission' ? 'permission request' : 'question'} (${result.question.id}).`
    case 'worker_lost':
      return [
        'worker_lost: everything else finished, but these workers ended without a report:',
        ...result.workers.map(
          (w) =>
            `  ${w.title ? `"${w.title}" ` : ''}task ${w.taskId}, dispatch ${w.dispatchId}${w.failure ? `: ${w.failure}` : ''}`
        )
      ].join('\n')
    case 'timed_out':
      return 'stage' in result && result.stage === 'settling'
        ? [
            'timed_out: still running. Run the same wait again to keep waiting:',
            ...result.holds.map((hold) => `  ${holdLine(hold)}`)
          ].join('\n')
        : null
    default:
      return null
  }
}

/** Exit code: 0 settled, 2 timed out, 3 needs an answer, 1 otherwise. */
export function forkAgentWaitSettledExitCode(result: ForkAgentWaitSettledResult): number {
  return result.status === 'settled'
    ? 0
    : result.status === 'timed_out'
      ? 2
      : result.status === 'needs_answer'
        ? 3
        : 1
}
