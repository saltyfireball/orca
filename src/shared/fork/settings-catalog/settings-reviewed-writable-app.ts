// BAD-1582: settings an agent's `orca settings` may write alone (the app's other preferences), by group, with the
// reason each widens nothing an agent may do or spend. settings-reviewed-writable.ts joins the parts.
import type { ReviewedGroup } from './settings-reviewed-writable'

export const FORK_REVIEWED_APP: readonly ReviewedGroup[] = [
  {
    reason:
      "a usage reader's own sign-in: it is never shown, and it decides which account's usage this host reads, not what an agent may do",
    keys: ['opencodeSessionCookie']
  },
  {
    reason:
      'which agent, model, runtime and usage source a launch uses; commands, arguments, environment and permission are held',
    keys: [
      'agentDefaultSurface',
      'agentDefaultSurfaceChosen',
      'agentHibernationIdleMs',
      'agentLaunchChoices',
      'agentStateRulesLiveUpdates',
      'agentStateRulesPath',
      'antigravityChatNaming',
      'antigravityGoogleSignIn',
      'antigravityServerAutoUpdateEnabled',
      'claudeCodeThemeSync',
      'claudeCodeThemeSyncOffer',
      'claudeCopiedSystemDefaultNoticeDismissed',
      'claudeOAuthUsageEnabled',
      'claudeSubagentNavigationEnabled',
      'codexSessionSourceHome',
      'codexShareHistoryAcrossAccounts',
      'codexSharedServerWarning',
      'computerAwakeMode',
      'defaultTuiAgent',
      'dismissedSkillFreshnessNudges',
      'keepComputerAwakeWhileAgentsRun',
      'keepScreenOn',
      'localAccountRuntime',
      'localAccountWslDistro',
      'localAgentRuntime',
      'localAgentWslDistro',
      'localWindowsRuntimeDefault',
      'minimaxEndpoint',
      'minimaxGroupId',
      'minimaxUsageModels',
      'opencodeWorkspaceId',
      'zcodePlanSite'
    ]
  },
  {
    reason: 'how chats look and behave for the person reading them',
    keys: [
      'nativeChatAppearance',
      'nativeChatAutoName',
      'nativeChatCiResultLines',
      'nativeChatComposerDetails',
      'nativeChatComposerMarkdown',
      'nativeChatComposerSpellcheck',
      'nativeChatContinueInTerminalButton',
      'nativeChatIdleCompaction',
      'nativeChatIdleStopMinutes',
      'nativeChatLinkBareGitHubReferences',
      'nativeChatInlineVisuals',
      'nativeChatLinkPreviews',
      'nativeChatMarkNewMessages',
      'nativeChatOpenedPullRequests',
      'nativeChatPromptSuggestions',
      'nativeChatProviders',
      'nativeChatQueueFollowUps',
      'botFollowUps',
      'nativeChatScrollToLatestOnSend',
      'nativeChatSendShortcut',
      'nativeChatSessionOptions',
      'nativeChatTurnDiffSummary',
      'promptCacheTimerEnabled',
      'promptCacheTtlMs'
    ]
  },
  {
    reason:
      "a confirmation the Orca window asks a person; an agent's own command never goes through that dialog",
    keys: [
      'skipCloseTerminalWithRunningProcessConfirm',
      'skipDeleteArtifactConfirm',
      'skipDeleteAutomationConfirm',
      'skipDeleteChatConfirm',
      'skipDeleteThreadConfirm',
      'skipDeleteWorktreeConfirm',
      'skipBotAgentSwitchConfirm',
      'skipNewHomeChatConfirm',
      'skipRemoveAccessConfirm',
      'skipRemovePhoneConfirm'
    ]
  },
  {
    reason:
      'where links and pages open and how the browser keeps them; Agent Browser Use itself is held',
    keys: [
      'browserClientHostedRemoteEnabled',
      'browserDefaultProfileIdByHostId',
      'browserExtensionsEnabled',
      'browserGuestWorktreeRetentionBudget',
      'browserMemorySaverHours',
      'browserPasswordsOfferToSave',
      'browserProfileScope',
      'browserSshWorkspaceRoutingDisabledTargetIds',
      'browserSshWorkspaceRoutingEnabled',
      'browserSshWorkspaceRoutingProbeSkippedTargetIds',
      // Only whether a sign-in page offers the import; the import itself is a person's click.
      'browserSuggestSignInImport',
      'desktopBrowserBridgeNoticedTargetIds',
      // The repos whose WSL-runtime-retired notice was shown.
      'wslRuntimeRetiredNoticeRepoIds',
      'openLinksInApp',
      'openLinksInAppInBackground',
      'openLinksInAppModifierInverts',
      'openLinksInAppPlacement',
      'openLinksInAppPreferencePrompted'
    ]
  },
  {
    reason:
      'a preview feature of the app; the preview that switches plugin frame isolation is held',
    keys: [
      'experimentalActivityCenter',
      'experimentalAgentDashboardEverEnabled',
      'experimentalAgentDashboardMode',
      'experimentalAgentDashboardPopout',
      'experimentalAgentDashboardShowIdle',
      'experimentalAgentHibernation',
      'experimentalAppRail',
      'experimentalCompactWorktreeCards',
      'experimentalEphemeralVms',
      // The loader new agents show (v1.4.327).
      'experimentalNewAgentLoader',
      'experimentalNewWorktreeCardStyle',
      'experimentalOrchestrationPanel',
      'experimentalPet',
      // Combines pack files in shallow clones (v1.4.324).
      'experimentalShallowCloneRepack',
      'experimentalSharedCodexServers',
      'experimentalSharedCodexServersUserSet',
      'experimentalSidekick',
      // Which sections the main sidebar lists (v1.4.320, was experimentalThreadsView).
      'showBotsSection',
      'showProjectsSection',
      'showThreadsSection',
      'experimentalUnifiedSidebar',
      'unifiedSidebarView',
      'experimentalWorktreeCardV2',
      'experimentalWslHosts'
    ]
  },
  {
    reason: 'the phone companion and emulator; pairing a device needs a person (BAD-1374)',
    keys: [
      'experimentalMobile',
      'mobileAutoRestoreFitMs',
      'mobileEmulatorAndroidGpu',
      'mobileEmulatorDefaultDeviceUdid',
      'mobileEmulatorEnabled',
      'mobileEmulatorOpeningMode',
      'mobileEmulatorRecentDevices',
      'mobilePairingConnectionMode'
    ]
  },
  {
    reason:
      'plugin suggestions and updates that ask for nothing new; plugin consents are guarded and the plugin system switch is held',
    keys: [
      'pluginDismissedFileTypes',
      'pluginFileTypeSuggestions',
      'pluginReplacementsOff',
      'pluginUpdatePolicy'
    ]
  },
  {
    reason:
      'an app, workspace, network or source-control preference; it limits nothing an agent may do',
    keys: [
      'appRailAutoHide',
      'artifactsEnabled',
      'autoRenameBranchFromWork',
      'avatarGenerationAgent',
      'branchPrefix',
      'branchPrefixCustom',
      'defaultLinearTeamSelection',
      'defaultRepoSelection',
      'defaultTaskSource',
      'defaultTaskViewPreset',
      'defaultWorktreeHostId',
      'electronHttp1CompatibilityMode',
      'floatingWorkspaceInSettings',
      'generatedAvatarDescriptions',
      'githubProjects',
      'gitlabProjects',
      'hostSettingOverrides',
      'httpProxyBypassRules',
      'jiraIssueKeyCasing',
      'languagePackSuggestionShown',
      'linuxTilingWindowMode',
      'localBaseRefSuggestionDismissed',
      'machineName',
      'mobilePairingInterface',
      'nestWorkspaces',
      'newTabMenuLayout',
      'newWorkspaceSetupOnly',
      'perfNoticesOff',
      'prAutoRefresh',
      'prBotAuthorOverrides',
      'projectGroupingMode',
      'projectGroupingOverrides',
      'refreshLocalBaseRefOnWorktreeCreate',
      'runtimePairingInterface',
      'sourceControlCompareAgainstUpstream',
      'sourceControlGroupOrder',
      'sourceControlViewMode',
      'visibleTaskProviders',
      'voice',
      'workspaceBoardAvailable',
      'workspaceDirHistory',
      'worktreeCardDetailsRow',
      'worktreeCardProjectBadge',
      'worktreeCardProjectName',
      'worktreeCardStyleInSettings',
      'worktreeVisibilityDefaults',
      'wslBridgeRemovalNoticesDismissed',
      'wslDriveLegacyGitRepoIds',
      'wslDriveRuntimeAsk',
      'wslHostOfferDismissed'
    ]
  }
]
