// Completion contract (BAD-676, BAD-763): who a worker_done is gated for. A worker started on this
// host has a Dispatch; a worker a paired computer started here has only an attachment, and its
// done goes home as a relay. Both are read into one shape, so one gate serves both.
import type { ForkRuntimeParts } from '../runtime-parts'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { RemoteDispatchAttachmentRow } from '../../runtime/orchestration/db/orchestration-records'

export type GateSubject = {
  dispatchId: string
  taskId: string
  worktreeId: string | null
  /** Where a message to the worker goes: its chat session and/or its terminal pane. */
  sessionId: string | null
  paneKey: string | null
  /** The agent kind the worker runs, when this host knows it. */
  agent: string | null
  /** BAD-1588: the agent was read from the terminal, as a plain dispatch has no worker start. */
  agentFromTerminal?: true
}

function agentOfStartOptions(raw: string | undefined | null): string | null {
  try {
    const options: unknown = JSON.parse(raw ?? '{}')
    const agent = (options as { agent?: unknown } | null)?.agent
    return typeof agent === 'string' ? agent : null
  } catch {
    return null
  }
}

/**
 * BAD-1562: the workspace of the terminal a Dispatch went to. A plain `orchestration dispatch` to a
 * terminal records no worker start, so the terminal is the only place its checkout is known.
 */
export type TerminalWorktreeReader = {
  parts: {
    records: {
      getTerminalWorktreeIdForPaneKey(paneKey: string): string | null
      getTerminalWorktreeIdForHandle(handle: string): string | null
      /** BAD-1588: the agent running in a terminal, the one its status and hooks read. */
      getLivePtyIdForPaneKey?(paneKey: string): string | null
      getTerminalPtyIdForHandle?(handle: string): string | null
    }
  }
} & ForkRuntimeParts<{ agents: 'getPaneTerminalAgent' }>

function terminalAgentOf(
  terminals: TerminalWorktreeReader | undefined,
  paneKey: string | null,
  handle: string | null
): string | null {
  try {
    const ptyId =
      (paneKey ? terminals?.parts.records.getLivePtyIdForPaneKey?.(paneKey) : null) ??
      (handle ? terminals?.parts.records.getTerminalPtyIdForHandle?.(handle) : null)
    return ptyId ? (terminals?.parts.agents.getPaneTerminalAgent(ptyId) ?? null) : null
  } catch {
    // A reloading terminal graph is unknown: the review keeps the default reviewer.
    return null
  }
}

function terminalWorktreeOf(
  terminals: TerminalWorktreeReader | undefined,
  paneKey: string | null,
  handle: string | null
): string | null {
  if (!terminals) {
    return null
  }
  return (
    (paneKey ? terminals.parts.records.getTerminalWorktreeIdForPaneKey(paneKey) : null) ??
    (handle ? terminals.parts.records.getTerminalWorktreeIdForHandle(handle) : null)
  )
}

/** The open Dispatch of a worker on this host; null once it settled. */
export function subjectOfDispatch(
  db: OrchestrationDb,
  dispatchId: string | undefined,
  terminals?: TerminalWorktreeReader
): GateSubject | null {
  if (!dispatchId) {
    return null
  }
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch || (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')) {
    return null
  }
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const paneKey = dispatch.assignee_pane_key ?? null
  const handle = dispatch.assignee_handle ?? null
  const started = agentOfStartOptions(worker?.start_options)
  const fromTerminal = started ? null : terminalAgentOf(terminals, paneKey, handle)
  return {
    dispatchId,
    taskId: dispatch.task_id,
    worktreeId: worker?.worktree_id ?? terminalWorktreeOf(terminals, paneKey, handle),
    sessionId: dispatch.assignee_orca_session_id ?? null,
    paneKey,
    agent: started ?? fromTerminal,
    ...(fromTerminal ? { agentFromTerminal: true as const } : {})
  }
}

/** A worker a paired computer started on this host. */
export function subjectOfRemoteAttachment(
  attachment: Pick<
    RemoteDispatchAttachmentRow,
    'dispatch_id' | 'task_id' | 'worktree_id' | 'pane_key'
  >
): GateSubject {
  return {
    dispatchId: attachment.dispatch_id,
    taskId: attachment.task_id,
    worktreeId: attachment.worktree_id,
    sessionId: null,
    paneKey: attachment.pane_key,
    agent: null
  }
}
