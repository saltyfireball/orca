// Fork (BAD-1828, FORK.md "orca agent wait --until settled"): `agent.wait` with `until: settled`
// follows the chat that took an `agent send` past its own turn: done only when that turn ended, the
// chat has no running or queued turn and no background task, every worker it started has ended or
// reported, and no mail is waiting to wake it. Upstream's plain wait is unchanged.
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { agentSendResultSchema } from '../../../shared/agent-conversations/agent-send-receipt-schema'
import type {
  ForkAgentWaitSettledResult,
  ForkSettleHold
} from '../../../shared/fork/agent-wait-settled'
import type { RpcContext } from '../../runtime/rpc/core'
import { requireInstalledStructuredHost } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { agentSendCallerKey } from '../../runtime/agent-conversations/agent-conversation-send'
import {
  admissionFence,
  readAgentSendVerdict
} from '../../runtime/agent-conversations/agent-conversation-wait-verdict'
import { readChatSettleHolds, readRunSettleHolds } from './settle-holds'

/** How long nothing may hold the chat before it counts as settled: a report's mail is marked read
 *  as it is handed to the chat, and the handover must not read as the end. */
export const FORK_SETTLE_QUIET_MS = 2_000
const POLL_MS = 500

type Clock = { now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void> }

const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const timer = setTimeout(done, ms)
      function done(): void {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      signal?.addEventListener('abort', done, { once: true })
    })
}

function parseJson(value: string | null): unknown {
  try {
    return value ? JSON.parse(value) : null
  } catch {
    return null
  }
}

export async function forkWaitForAgentSendSettled(
  ctx: RpcContext,
  request: { requestId: string; timeoutMs?: number },
  clock: Clock = realClock
): Promise<ForkAgentWaitSettledResult> {
  const { requestId } = request
  const deadline =
    clock.now() + Math.min(request.timeoutMs ?? AGENT_WAIT_DEFAULT_MS, AGENT_WAIT_MAX_MS)
  // The same receipt the plain wait reads: this caller's own `agent send`.
  const db = ctx.runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  const callerFingerprint =
    ctx.authenticatedCallerFingerprint ?? db?.mutationReceipts.getLocalMutationCallerFingerprint()
  const row =
    db && callerFingerprint
      ? db.mutationReceipts.getMutationReceipt(callerFingerprint, requestId)
      : null
  if (!db || !callerFingerprint || !row || row.method !== 'agent.send') {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  if (row.state !== 'completed') {
    return { requestId, status: 'unproven', reason: 'admission_unknown' }
  }
  const stored = agentSendResultSchema.safeParse(parseJson(row.receipt))
  if (!stored.success) {
    return { requestId, status: 'unproven', reason: 'receipt_unreadable' }
  }
  if (stored.data.status === 'refused') {
    return { requestId, status: 'refused', reason: 'send_refused', message: stored.data.message }
  }
  const { orcaSessionId, chat } = stored.data.receipt
  const host = await requireInstalledStructuredHost(ctx, chat.sessionId)
  const fenced = await admissionFence(host.deps.store, chat, agentSendCallerKey(callerFingerprint))
  if (fenced) {
    return { requestId, orcaSessionId, ...fenced }
  }
  const orchestration = ctx.runtime.parts.orchestration.getOrchestrationDb()
  let quietSince: number | null = null
  for (;;) {
    if (ctx.signal?.aborted) {
      return { requestId, orcaSessionId, status: 'unproven', reason: 'unread' }
    }
    const verdict = await readAgentSendVerdict(host, chat, true).catch(() => null)
    if (!verdict) {
      return { requestId, orcaSessionId, status: 'unproven', reason: 'unread' }
    }
    if (verdict.status !== 'done' && verdict.status !== 'timed_out') {
      return { requestId, orcaSessionId, ...verdict }
    }
    const chatRead = await readChatSettleHolds(host, chat.sessionId)
    if (chatRead.question) {
      return { requestId, orcaSessionId, status: 'needs_answer', question: chatRead.question }
    }
    const runRead = readRunSettleHolds(orchestration, orcaSessionId, row.created_at)
    const holds: ForkSettleHold[] = [
      ...(verdict.status === 'timed_out'
        ? [{ kind: 'send_turn' as const, stage: verdict.stage }]
        : []),
      ...chatRead.holds,
      ...runRead.holds
    ]
    const now = clock.now()
    if (holds.length > 0) {
      quietSince = null
    } else {
      quietSince ??= now
      if (now - quietSince >= FORK_SETTLE_QUIET_MS) {
        return runRead.lost.length > 0
          ? { requestId, orcaSessionId, status: 'worker_lost', workers: runRead.lost }
          : { requestId, orcaSessionId, status: 'settled' }
      }
    }
    if (now >= deadline) {
      return { requestId, orcaSessionId, status: 'timed_out', stage: 'settling', holds }
    }
    await clock.sleep(Math.min(POLL_MS, Math.max(0, deadline - now)), ctx.signal)
  }
}
