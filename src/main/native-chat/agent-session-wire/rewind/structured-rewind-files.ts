import type {
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { persistRewindRecord } from './structured-rewind-record'

/** Verify checkpoint availability, idle workspace, and unlocked index before mutating the provider. */
export async function checkStructuredRewindFilesAvailability(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  itemId: string
): Promise<AgentSessionRewindReason | null> {
  if (!context.rewindCheckpoints) {
    return 'unsupported'
  }
  return context.rewindCheckpoints.preflightRestoreForRewind(sessionId, itemId)
}

export async function persistRefusedStructuredRewind(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  prepared: AgentSessionRewindRecord,
  reason: AgentSessionRewindReason
): Promise<void> {
  const fence = context.deps.store.requireWritableRecord(sessionId).lease.runtimeFence
  await persistRewindRecord(context.deps.store, sessionId, fence, {
    ...prepared,
    phase: 'refused',
    reason
  })
  const currentJournal = context.sessions.get(sessionId)?.journal
  if (currentJournal) {
    context.publish(sessionId, currentJournal)
  }
}

/** Persist provider-succeeded, restore files once in the live call, and record the outcome. */
export async function finalizeStructuredRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  fence: number,
  prepared: AgentSessionRewindRecord,
  restoreFiles: boolean,
  agreedFiles?: readonly string[]
): Promise<
  Pick<
    AgentSessionRewindResult,
    | 'filesRestored'
    | 'filesKeptOfUnknownAge'
    | 'filesRollbackIncomplete'
    | 'filesPartlyRestored'
    | 'filesLeftOut'
    | 'filesHandMade'
    | 'filesHandMadeMore'
  >
> {
  const { store } = context.deps
  await persistRewindRecord(store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded'
  })
  if (!restoreFiles || !context.rewindCheckpoints) {
    return {}
  }
  const restored = await context.rewindCheckpoints.restoreForRewind(
    sessionId,
    prepared.itemId,
    prepared.operationId,
    agreedFiles
  )
  const filesPartlyRestored = restored.ok ? undefined : restored.partlyRestored
  const files = {
    filesRestored: restored.ok,
    // Fork (BAD-2233): the flag also tells an older client, which reads no names.
    ...(restored.ok && (restored.keptFilesOfUnknownAge || restored.handMade)
      ? { filesKeptOfUnknownAge: true }
      : {}),
    ...(restored.ok && restored.handMade ? { filesHandMade: restored.handMade } : {}),
    ...(restored.ok && restored.handMadeMore ? { filesHandMadeMore: restored.handMadeMore } : {}),
    // Fork (BAD-2198)
    ...(restored.ok && restored.leftOut ? { filesLeftOut: restored.leftOut } : {}),
    ...(filesPartlyRestored ? { filesRollbackIncomplete: true, filesPartlyRestored } : {})
  }
  await persistRewindRecord(store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded',
    ...files
  })
  return files
}
