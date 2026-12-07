// Agent guards (BAD-1476): the guards' two files in the data folder, each kept with a latch
// (`guarded-state-file.ts`), opened for the service. Keep electron out of this file.
import type { IdleRecoverySettingsSource } from '../../../shared/fork/idle-recovery-settings'
import { checkAgentGuardScopeState, loadAgentGuardScopeState } from './agent-guards-scopes'
import { noticeAgentGuardFileChanged } from './agent-guards-host'
import {
  agentGuardsFile,
  pruneAgentGuardRecords,
  serializeAgentGuardRecords,
  type AgentGuardRecords
} from './agent-guards-state'
import { automationCapsFile } from './automation-caps-state'
import type { GuardedStateNotice } from './guarded-state-file'

export type AgentGuardFiles = {
  records: AgentGuardRecords
  /** Saves the records; a failed write is logged. */
  save: () => Promise<void>
  /** Writes back a file moved, deleted or changed since the last save. */
  check: () => Promise<void>
}

/** Loads the records and the automations' caps; call once, before the engine starts. */
export async function openAgentGuardFiles(
  stateDirectory: string,
  settings: () => IdleRecoverySettingsSource
): Promise<AgentGuardFiles> {
  const notice = (next: GuardedStateNotice): void => noticeAgentGuardFileChanged(next, settings())
  const file = agentGuardsFile(stateDirectory, notice)
  const records = await file.load(serializeAgentGuardRecords)
  pruneAgentGuardRecords(records, Date.now())
  await loadAgentGuardScopeState(automationCapsFile(stateDirectory, notice))
  return {
    records,
    save: () =>
      file
        .write(serializeAgentGuardRecords(records))
        .catch((error: unknown) => console.warn('[fork-agent-guards] could not save', error)),
    check: async () => {
      await file.check()
      await checkAgentGuardScopeState()
    }
  }
}
