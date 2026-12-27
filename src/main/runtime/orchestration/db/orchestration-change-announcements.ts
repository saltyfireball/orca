import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentActivityOrchestrationResult } from '#shared/rpc-contract/agent-activity/agent-activity-params'
import {
  forkWorkerCleanupOwnsRelease,
  installForkWorkerCleanup
} from '../../../fork/worker-cleanup/worker-cleanup-service'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { createAgentOrchestrationChangeNotice } from '../../workspaces/persisted-surfaces/agent-orchestration-change-notice'
import { AgentOrchestrationSnapshotRevision } from '../../workspaces/persisted-surfaces/agent-orchestration-snapshot-revision'
import type { DispatchRowNotice } from './worker-status-notice'
import type { OrchestrationDb } from './orchestration-db'

export type OrchestrationChangeAudience = {
  getDb(): OrchestrationDb | null
  /** Fork: the runtime its worker cleanup runs in. */
  forkRuntime: Parameters<typeof installForkWorkerCleanup>[0]
  getStore(): Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged' | 'getRepos'> | null
  readLineageByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined
  workerProgressed(dispatchId: string): void
  workerStatusChanged: DispatchRowNotice
  federatedWorkersChanged(dispatchIds: readonly string[]): void
  sessionWorkersChanged(sessionId: string): void
  repliesChanged(): void
  lineageChanged(): void
  rearmAutoRelease(): void
}

/** Tells the database's readers what a write changed: worker status, lineage, a session's workers, deadlines. */
export class OrchestrationChangeAnnouncements {
  private readonly lineage: AgentOrchestrationSnapshotRevision
  private readonly noteLineageChanged: () => void
  private watchesAutoReleaseSetting = false

  constructor(private readonly audience: OrchestrationChangeAudience) {
    this.lineage = new AgentOrchestrationSnapshotRevision(() => audience.readLineageByPaneKey())
    this.noteLineageChanged = createAgentOrchestrationChangeNotice(() => audience.lineageChanged())
  }

  lineageSince(sinceRevision?: number): AgentActivityOrchestrationResult {
    return this.lineage.since(sinceRevision)
  }

  bind(db: OrchestrationDb): void {
    const { audience } = this
    // A worker can settle with no agent phase change (a failed start, a release); bots re-read.
    db.workerStatusListener = (dispatchId, change, workerSessionId) => {
      if (change === 'progress' && dispatchId !== null) {
        audience.workerProgressed(dispatchId)
        return
      }
      audience.workerStatusChanged(dispatchId, change, workerSessionId)
      this.lineage.invalidate()
      audience.repliesChanged()
      this.noteLineageChanged()
    }
    db.workerTerminalAutoReleaseListener = () => {
      if (audience.getDb() === db) {
        audience.rearmAutoRelease()
      }
    }
    db.sessionWorkersListener = (sessionId) => audience.sessionWorkersChanged(sessionId)
    // A paired server's changed verdict writes no row, so its readers are told here.
    db.federatedWorkersListener = (dispatchIds) => {
      audience.federatedWorkersChanged(dispatchIds)
      audience.repliesChanged()
      const sessions = new Set(
        dispatchIds.flatMap(
          (id) => db.dispatches.getDispatchContextById(id)?.creator_orca_session_id ?? []
        )
      )
      for (const sessionId of sessions) {
        db.sessionWorkersListener?.(sessionId)
      }
    }
    // Fork worker cleanup takes over finished workers while its setting is on (FORK.md).
    db.workerAutoReleaseEnabled = () => {
      const settings = audience.getStore()?.getSettings?.()
      return (
        settings?.orchestrationWorkerAutoReleaseEnabled !== false &&
        !forkWorkerCleanupOwnsRelease(settings)
      )
    }
    installForkWorkerCleanup(audience.forkRuntime, audience.getStore())
    this.watchAutoReleaseSetting()
  }

  private watchAutoReleaseSetting(): void {
    const store = this.audience.getStore()
    if (!store?.onSettingsChanged || this.watchesAutoReleaseSetting) {
      return
    }
    this.watchesAutoReleaseSetting = true
    // Turning the setting off drops the timer; turning it on finds the deadlines still due.
    store.onSettingsChanged((updates) => {
      const watched =
        'orchestrationWorkerAutoReleaseEnabled' in updates || 'forkWorkerCleanup' in updates
      if (watched && this.audience.getDb()) {
        this.audience.rearmAutoRelease()
      }
    })
  }
}
