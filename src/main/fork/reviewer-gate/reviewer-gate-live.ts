// Reviewer gate (BAD-683, FORK.md): the live wiring.
// - `forkStoreReviewGate(db, taskId, rawParams)`: from taskCreate and worker-start, saves the review
//   the request asked for (nothing when it asked for none).
// - `forkReviewWorkerDone(...)`: called after the completion contract passed, before a worker_done
//   is stored. It returns a receipt to answer with (the report is held or turned back), the params
//   to carry on with, or an escalation. A Task that asks for no review is returned as is.
import type { ForkDoneRefusedReceipt } from '#shared/orchestration/mailbox/orchestration-send-result'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  forkReviewGateOf,
  readReviewerGateSettings,
  reviewerAgentFor,
  type ReviewerGateSettings
} from '../../../shared/fork/reviewer-gate'
import type { GateDeps } from '../completion-contract/completion-gate'
import type { GateSubject } from '../completion-contract/gate-subject'
import { notifyContractInboxChanged } from '../completion-contract/contract-inbox'
import { sendIdleRecoveryAnswer } from '../idle-recovery/idle-recovery-wake'
import { runReviewGate, type ReviewGateDeps } from './reviewer-gate'
import { readReviewGate, saveReviewGate } from './reviewer-store'

export function forkStoreReviewGate(db: OrchestrationDb, taskId: string, rawParams: unknown): void {
  const gate = forkReviewGateOf(rawParams)
  if (gate) {
    saveReviewGate(db, taskId, gate)
  }
}

/**
 * BAD-798: a worker a paired computer attached here has no recorded agent at its done, which would
 * pick Codex even for a Codex worker. A review that names no reviewer is pinned now, while the
 * agent it starts is known, to the other provider.
 */
export function forkPinAttachedReviewer(
  db: OrchestrationDb,
  taskId: string,
  workerAgent: string | null | undefined
): void {
  const found = readReviewGate(db, taskId)
  if (!workerAgent || !found || found.implicit || found.gate.agent) {
    return
  }
  saveReviewGate(db, taskId, { ...found.gate, agent: reviewerAgentFor(workerAgent, null) })
}

export function forkReviewerGateSettings(runtime: OrcaRuntimeService): ReviewerGateSettings {
  // Before the store attaches the defaults apply; a worker_done must not fail on it.
  let settings: unknown = null
  try {
    settings = runtime.parts.host.requireStore().getSettings()
  } catch {
    settings = null
  }
  return readReviewerGateSettings(settings as never)
}

/** A message into the worker's own chat (or terminal), the way a person's message is sent. */
async function deliverToWorker(
  subject: GateSubject,
  text: string
): Promise<boolean | 'unreachable'> {
  if (!subject.sessionId && !subject.paneKey) {
    return 'unreachable'
  }
  const agent = subject.agent ?? ''
  if (subject.sessionId) {
    const outcome = await sendIdleRecoveryAnswer(subject.sessionId, text, { kind: 'chat', agent })
    if (outcome === 'sent') {
      return true
    }
  }
  if (subject.paneKey) {
    return (
      (await sendIdleRecoveryAnswer(subject.paneKey, text, { kind: 'terminal', agent })) === 'sent'
    )
  }
  return false
}

/**
 * BAD-820: a result the worker's chat or terminal would not take goes to its orchestration
 * mailbox (`dispatch:<id>`), as a coordinator's message would. Orca's mail delivery types it in
 * when the terminal can take it, and `orca orchestration check` shows it either way.
 */
function mailToWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  taskId: string,
  dispatchId: string,
  text: string
): boolean {
  // A worker a paired computer attached here has its Run there; its mail goes home, not here.
  const context = db.dispatches.getDispatchContextById(dispatchId)
  if (!context || (context.status !== 'pending' && context.status !== 'dispatched')) {
    return false
  }
  const runId = context.run_id
  const to = `dispatch:${dispatchId}`
  const message = db.messages.insertMessage({
    from: db.runs.getRun(runId)?.coordinator_handle ?? `run:${runId}`,
    to,
    subject: `Review gate: Task ${taskId}`,
    body: text,
    type: 'status',
    runId
  })
  try {
    runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
  } catch {
    // The mail is stored: delivery's own recheck and the worker's next check still find it.
  }
  return true
}

export function liveReviewDeps(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  workspaceOf: GateDeps['workspace'],
  subject: GateSubject
): ReviewGateDeps {
  return {
    db,
    settings: () => forkReviewerGateSettings(runtime),
    workspace: async (worktreeId) => {
      const workspace = await workspaceOf(worktreeId)
      return workspace
        ? {
            target: workspace.target,
            git: workspace.git,
            runner: workspace.runner,
            repoBaseRef: workspace.repoBaseRef ?? null,
            creationBase: workspace.creationBase ?? null,
            primary: workspace.primary ?? null,
            ...(workspace.recordBase ? { recordBase: workspace.recordBase } : {})
          }
        : null
    },
    workerAgent: () => subject.agent,
    deliver: (_dispatchId, text) => deliverToWorker(subject, text),
    mail: async (dispatchId, text) => mailToWorker(runtime, db, subject.taskId, dispatchId, text),
    // BAD-820: a reviewer that could not run tells the Run's coordinator now; the worker is waiting.
    escalate: async ({ taskId, dispatchId, text }) => {
      const context = db.dispatches.getDispatchContextById(dispatchId)
      if (!context) {
        return
      }
      const message = db.messages.insertMessage({
        from: context.assignee_handle ?? `dispatch:${dispatchId}`,
        to: `run:${context.run_id}`,
        subject: `Review gate: Task ${taskId}`,
        body: text,
        type: 'escalation',
        payload: JSON.stringify({ taskId }),
        runId: context.run_id,
        senderDispatchId: dispatchId
      })
      notifyContractInboxChanged()
      runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
    }
  }
}

type SendShape = {
  type?: string
  subject: string
  body?: string
  payload?: string
  [key: string]: unknown
}

function workerSucceeded(payload: string | undefined): boolean {
  try {
    const parsed: unknown = JSON.parse(payload ?? '{}')
    return !(
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { outcome?: unknown }).outcome === 'failed'
    )
  } catch {
    return true
  }
}

export async function forkReviewWorkerDone<P extends SendShape>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  params: P,
  subject: GateSubject | null,
  workspaceOf: GateDeps['workspace']
): Promise<{ kind: 'carry-on'; params: P } | { kind: 'answer'; receipt: ForkDoneRefusedReceipt }> {
  if (params.type !== 'worker_done' || !subject) {
    return { kind: 'carry-on', params }
  }
  // Cheap read first: with no request and no all-Tasks setting nothing else loads.
  if (!readReviewGate(db, subject.taskId) && !forkReviewerGateSettings(runtime).allTasks) {
    return { kind: 'carry-on', params }
  }
  // BAD-1588: a plain dispatch's agent comes from its terminal; pin the other provider (BAD-798's
  // path) while it is known, so a later round does not fall back to Codex.
  if (subject.agentFromTerminal) {
    forkPinAttachedReviewer(db, subject.taskId, subject.agent)
  }
  const outcome = await runReviewGate(liveReviewDeps(runtime, db, workspaceOf, subject), {
    taskId: subject.taskId,
    dispatchId: subject.dispatchId,
    worktreeId: subject.worktreeId,
    outcome: workerSucceeded(params.payload) ? 'succeeded' : 'failed'
  })
  switch (outcome.kind) {
    case 'none':
      return { kind: 'carry-on', params }
    case 'pass':
      return {
        kind: 'carry-on',
        params: { ...params, body: [params.body, outcome.evidence].filter(Boolean).join('\n\n') }
      }
    case 'skipped':
      return {
        kind: 'carry-on',
        params: { ...params, body: [params.body, outcome.note].filter(Boolean).join('\n\n') }
      }
    case 'hold':
      return {
        kind: 'answer',
        receipt: {
          lifecycle: { action: 'rejected', code: 'review_pending', reason: outcome.text }
        }
      }
    case 'escalate':
      return {
        kind: 'carry-on',
        params: {
          ...params,
          type: 'escalation',
          subject: `Review gate: Task ${subject.taskId}`,
          body: outcome.text,
          payload: JSON.stringify({ taskId: subject.taskId })
        }
      }
  }
}
