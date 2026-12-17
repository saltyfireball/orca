// BAD-1582: settings an agent's `orca settings` may write alone (the fork's own features), by group, with the
// reason each widens nothing an agent may do or spend. settings-reviewed-writable.ts joins the parts.
import type { ReviewedGroup } from './settings-reviewed-writable'

export const FORK_REVIEWED_FORK: readonly ReviewedGroup[] = [
  {
    reason:
      'tuning of a gate that stays on: a timeout, a model, an output length or a round limit that escalates to the coordinator or stops unmet, never passes the work (BAD-1590)',
    keys: [
      'forkCompletionContractMaxRounds',
      'forkCompletionContractOutputLines',
      'forkCompletionContractTimeoutSeconds',
      'forkGoalLoopIdleSeconds',
      'forkGoalLoopMaxRounds',
      'forkGoalLoopOutputLines',
      'forkGoalLoopPostToChat',
      'forkGoalLoopStallLimit',
      'forkGoalLoopTimeoutSeconds',
      'forkReviewerGateMaxConcurrent',
      'forkReviewerGateModel',
      'forkReviewerGateOutputLines',
      'forkReviewerGateTimeoutSeconds'
    ]
  },
  {
    reason:
      "the app's own record of account switching and how accounts are named; switching, paused accounts and the account order wait for a person",
    keys: [
      'accountCooldowns',
      'accountFallbackCooldowns',
      'antigravityAccountSwitchRunningSessions',
      'automaticAccountSwitchFloors',
      'automaticAccountSwitchHandledCuts',
      'automaticAccountSwitchHistory',
      'claudeAccountSwitchRunningSessions',
      'forkShowAccountChip',
      'managedAccountDisplayNames'
    ]
  },
  {
    // BAD-1629: the update channel, whether an update installs by itself (or at all) and how long a
    // release waits are person-only (settings-access.ts): dev offers unconfirmed builds of main and
    // checks every 10 minutes, so these choose the code this host runs next.
    reason:
      'whether the app checks installed agent CLIs for updates; it installs nothing, and which app builds this host installs waits for a person',
    keys: ['checkAgentCliUpdates']
  },
  {
    reason:
      'how the babysitter and PR nudges talk to the chat that owns a pull request; which repos are babysat and auto-merge wait for a person',
    keys: [
      'forkPrBabysitMaxRounds',
      'forkPrBabysitMergeMethod',
      'forkPrBabysitWaitMinutes',
      'forkPrNudgeCommenters',
      'forkPrNudgeConflictUpdate',
      'forkPrNudgeConflicts',
      'forkPrNudgeEnabled',
      'forkPrNudgeMaxAttempts',
      'forkPrNudgeReviews'
    ]
  },
  {
    reason: 'what the owner is told and when; the addresses and commands notices go to are held',
    keys: [
      'forkBotOwnerSteps',
      'forkBotOwnerStepsAutoAnswer',
      'forkBotOwnerStepsOpenInTerminal',
      'forkDigest',
      'forkDigestDesktop',
      'forkDigestHour',
      'forkDigestPullRequests',
      'forkDigestWebhook',
      'forkInboxBotAsks',
      'forkInboxBotAsksPhone',
      'forkInboxNotifyDesktop',
      'forkNeedsYou',
      'forkNeedsYouQuickAnswers',
      'forkServerHealth',
      'forkServerHealthAlertDesktop',
      'forkServerHealthAlertWebhook',
      'forkServerHealthOfflineMinutes',
      'forkServerHealthRecoverySeconds',
      'forkSyncNotice',
      'forkSyncNoticeStaleDays'
    ]
  },
  {
    reason:
      'which machine, agent and model new work starts on; the permission it runs with is held',
    keys: [
      'forkBatchStart',
      'forkBatchStartAutoHost',
      'forkBatchStartKeepOpen',
      'forkBatchStartSetupMissing',
      'forkBestOf',
      'forkBestOfAgents',
      'forkBestOfHistory',
      'forkBestOfLoserAction',
      'forkBestOfPlacement',
      'forkLaunchDefaults',
      'forkPlacement',
      'forkPlacementAutoWhenUnnamed',
      'forkQuickTask',
      'forkQuickTaskPlacement',
      'forkQuickTaskRouterAgent',
      'forkQuickTaskRouterModel',
      'forkQuickTaskShortcut'
    ]
  },
  {
    reason:
      'upkeep of paired servers and their routes; the addresses, signatures, whether this host takes update requests and whether this desktop updates its servers by itself (BAD-1683) are held',
    keys: [
      'forkEndpointFailover',
      'forkEndpointFailoverRetrySeconds',
      'forkEndpointLearnAddresses',
      'forkEndpointLearnSameSubnetOnly',
      'forkPooledLimits',
      'forkPooledLimitsServers',
      'forkServerHeartbeatMethod',
      'forkServerHeartbeatSeconds',
      'forkServerSetupOffer',
      'forkServerSetupParent',
      'forkServerSetupReadiness',
      'forkServerUpdateAutoRollback',
      'forkServerUpdateInstallCapMinutes',
      'forkServerUpdateReadySeconds',
      'forkServerUpdateTurnWaitMinutes'
    ]
  },
  {
    reason:
      'what happens to finished, idle or lost workers and chats: archive keeps unmerged work, retries are bounded and go to the coordinator, closing keeps history. BAD-1625: the idle sweep mode, the chats a person paused and the usage-limit resume switch wait for a person (settings-access.ts); the timings and caps here only change when the sweep or a resume runs',
    keys: [
      'forkAutomationRunAutoClose',
      'forkAutomationRunAutoCloseGraceMinutes',
      'forkBotChatAutoClose',
      'forkBotChatAutoCloseGraceMinutes',
      'forkBotChatAutoCloseIdleHours',
      'forkBotChatRecentMinutes',
      'forkBoundaryCompactIdleSeconds',
      'forkBoundaryCompactMaxWaitMinutes',
      'forkBoundaryCompactMode',
      'forkBoundaryCompactPreferCold',
      'forkBoundaryCompactThresholdTokens',
      'forkChatSleep',
      'forkChatSleepIdleMinutes',
      'forkChatSleepKeepVisible',
      'forkChatStallAutoRelease',
      'forkChatStallMinutes',
      'forkChatSurvive',
      'forkIdleSweepClassifierTimeoutSeconds',
      'forkIdleSweepIdleSeconds',
      'forkIdleSweepMaxWakes',
      'forkIdleSweepRecheckMaxMinutes',
      'forkIdleSweepWorkers',
      'forkLimitResumeBackoffMinutes',
      'forkLimitResumeCodexSwitchPrompt',
      'forkLimitResumeDelaySeconds',
      'forkLimitResumeHoldMaxMinutes',
      'forkLimitResumeHoldWhileTyping',
      'forkLimitResumeMaxTries',
      'forkLimitResumeTerminals',
      'forkSleepersButton',
      'forkSleepersPinned',
      'forkWorkerArchive',
      'forkWorkerArchiveDelayMinutes',
      'forkWorkerCleanup',
      'forkWorkerCleanupAction',
      'forkWorkerCleanupGraceMinutes',
      'forkWorkerCleanupOnDone',
      'forkWorkerCleanupOnMerged',
      'forkWorkerRetry',
      'forkWorkerRetryBackoffSeconds',
      'forkWorkerRetryMax',
      'forkWorkerRetryMaxBackoffSeconds',
      'forkWorkerTerminalStopMinutes'
    ]
  },
  {
    reason: 'how long and how large the safety copies are; switching them off waits for a person',
    keys: [
      'forkTurnCheckpointKeep',
      'forkTurnCheckpointMaxFileMb',
      'forkTurnCheckpointMaxStoreMb',
      'forkTurnCheckpointRetentionDays',
      'forkWorktreeReclaimIdleDays',
      'forkWorktreeSnapshotRetentionDays'
    ]
  },
  {
    reason:
      'workspace ports, clones, moves, main sync of clean branches and the lost work scan; they change no limit on agents',
    keys: [
      'forkApfsCloneCheckout',
      'forkApfsCloneFolders',
      'forkBranchClashes',
      'forkBranchClashesBehindThreshold',
      'forkBranchClashesIntervalMinutes',
      'forkBranchClashesPairedServers',
      'forkBranchClashesUncommitted',
      'forkLostWork',
      'forkMainSync',
      'forkMainSyncMinutes',
      'forkMainSyncProjects',
      'forkMainSyncSkipInUse',
      'forkMemoryPauseLaunches',
      'forkMemoryPollSeconds',
      'forkMemoryWarnPressure',
      'forkMemoryWarnSwapGb',
      'forkWorktreeMove',
      'forkWorktreePorts',
      'forkWorktreePortsCount',
      'forkWorktreePortsFrom',
      'forkWorktreePortsTo'
    ]
  },
  {
    reason:
      'a fork feature for the owner (review guides, exports, usage history, chat helpers, snooze, tags, the sidebar); it widens nothing an agent may do',
    keys: [
      'forkAgentStateColors',
      'forkAgentStateColorsByState',
      'forkAgentStateColorsStrength',
      'forkAgentStateColorsWhere',
      'forkBoard',
      'forkBotHiddenChats',
      'forkBotRowAskJump',
      'forkBotRowBadges',
      'forkBotRowColors',
      'forkCacheColdCue',
      'forkCacheColdThresholdTokens',
      'forkCacheWindowMinutes',
      'forkCardAskOwner',
      'forkChatHandoff',
      'forkChatHandoffBudgetTokens',
      'forkChatHandoffReuse',
      'forkChildTallyCountFinished',
      'forkChildTallyCountTasks',
      'forkCustomAppThemeDark',
      'forkCustomAppThemeLight',
      'forkCustomAppThemeTerminalBefore',
      'forkCustomAppThemes',
      'forkLetters',
      'forkPromptStash',
      'forkReviewGuideAutoWrite',
      'forkReviewGuideInstructions',
      'forkReviewGuideMaxPatchKiB',
      'forkReviewGuideTimeoutMinutes',
      'forkReviewGuides',
      'forkRowContext',
      'forkRowFixChecks',
      'forkRowPrChip',
      'forkRowSpend',
      'forkSavedPromptsEnabled',
      'forkSessionExportIncludeActivity',
      'forkSessionExportMaxEntries',
      'forkShowChildTally',
      'forkSnooze',
      'forkSnoozeEveningHour',
      'forkSnoozeIdleDays',
      'forkSnoozeMorningHour',
      'forkSnoozeWakeOnAttention',
      'forkSnoozeWakeOnFailure',
      'forkSnoozeWakeOnOpen',
      'forkUsageCardPattern',
      'forkUsageRetentionDays',
      'forkVisualFallback',
      'forkVisualImageMaxMiB',
      'forkWorkspaceTagFilter',
      'forkWorkspaceTags',
      'forkWorkspaceTagsEnabled'
    ]
  }
]
