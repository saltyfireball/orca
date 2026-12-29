// The fork's bridges, one spread in src/preload/index.ts, which sits at max-lines (BAD-1640).
import type { PreloadApi } from '../api-types'
import { forkUpdateInstallWaitApi } from './update-install-wait-bridge'
import { forkLostWorkApi } from './lost-work-bridge'
import { forkChatSleepApi } from './chat-sleep-bridge'
import { forkBoundaryCompactionApi } from './boundary-compaction-bridge'
import { forkMemoryApi } from './memory-truth-bridge'
import { forkAgentQueueApi } from './agent-queue-bridge'
import { forkGateApi } from './gate-bridge'
import { forkSnoozeApi } from './snooze-bridge'
import { forkClashesApi } from './branch-clashes-bridge'
import { forkReviewGuideApi } from './review-guide-bridge'
import { forkLettersApi } from './letters-bridge'
import { forkQuickTaskApi } from './quick-task-bridge'
import { forkChatStallApi } from './chat-stall-bridge'
import { forkGoalWaitsApi } from './goal-wait-bridge'
import { forkLimitResumeApi } from './limit-resume-bridge'
import { forkAgentGuardsApi } from './agent-guards-bridge'
import { forkWorkerCleanupApi } from './worker-cleanup-bridge'
import { forkMcpProfilesApi } from './mcp-profiles-bridge'
import { forkUsageLedgerApi } from './usage-ledger-bridge'
import { forkSyncStatusApi } from './sync-status-bridge'
import { forkThirdPartyNoticesApi } from './third-party-notices-bridge'
import { forkIdleRecoveryApi } from './idle-recovery-bridge'

import { forkSkillCommandApi } from './skill-command-bridge'

export const forkPreloadApi = {
  forkSkillCommand: forkSkillCommandApi,
  forkUpdateInstallWait: forkUpdateInstallWaitApi,
  forkLostWork: forkLostWorkApi,
  forkChatSleep: forkChatSleepApi,
  forkBoundaryCompaction: forkBoundaryCompactionApi,
  forkMemory: forkMemoryApi,
  forkAgentQueue: forkAgentQueueApi,
  forkGate: forkGateApi,
  forkChatStall: forkChatStallApi,
  forkLimitResume: forkLimitResumeApi,
  forkGoalWaits: forkGoalWaitsApi,
  forkAgentGuards: forkAgentGuardsApi,
  forkWorkerCleanup: forkWorkerCleanupApi,
  forkMcpProfiles: forkMcpProfilesApi,
  forkUsageLedger: forkUsageLedgerApi,
  forkSyncStatus: forkSyncStatusApi,
  forkThirdPartyNotices: forkThirdPartyNoticesApi,
  forkIdleRecovery: forkIdleRecoveryApi,
  forkSnooze: forkSnoozeApi,
  forkClashes: forkClashesApi,
  forkReviewGuide: forkReviewGuideApi,
  forkLetters: forkLettersApi,
  forkQuickTask: forkQuickTaskApi
} satisfies Partial<PreloadApi>
