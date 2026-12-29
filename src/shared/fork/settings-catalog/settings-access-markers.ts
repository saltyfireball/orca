// Settings from the CLI (FORK.md): the one-time markers `orca settings` may not write (split out of
// settings-access.ts for its line limit). Typed against `GlobalSettings`, so a renamed or removed
// marker fails the type check.
import type { GlobalSettings } from '../../settings/global-settings-types'

/** One-time migration and "already defaulted" markers. */
export const MARKERS: readonly (keyof GlobalSettings)[] = [
  // v1.4.327 merge: which work tips a bot already gave its owner, and how far the unified
  // sidebar's introduction got.
  'botWorkIntro',
  'unifiedSidebarIntro',
  // v1.4.324 merge: that the owner answered whether to keep a moved project's edits.
  'wslMoveKeptEditsAnswered',
  // v1.4.322 merge: what the portable settings file governs and what it still lacks, and the hash
  // of a superseded parked key; the app records both itself.
  'settingsFileState',
  'legacyOpencodeGoApiKeySupersededHash',
  // v1.4.320 merge: how far the sidebar sections introduction got, and what its preview puts back.
  'sidebarSectionsIntro',
  // v1.4.319 merge: when an unset agent CLI update mode starts to mean auto-update, which the app
  // records after a new user's first day.
  'agentCliAutoUpdateDefault',
  // v1.4.317 merge: the Bun AOT rollout's enrollment and opt-out and the frozen Skills page flag,
  // which the app records itself.
  'bunAotRolloutEnrolledChannels',
  'experimentalBunAotRuntimeOptOut',
  'skillsPageAvailable',
  // v1.4.309 merge: the owner saw the agent CLI auto-update prompt; set by it, never by an agent.
  'agentCliAutoUpdatePromptSeen',
  'agentWorkspaceTrustExistingReposMigrated',
  'agentYoloDefaultsMigrated',
  'agentsSidebarIntroShown',
  'agentsSidebarMigratedFromExperimental',
  'autoRenameBranchFromWorkDefaultedOn',
  'claudeAgentTeamsDefaultDisabledMigrated',
  'experimentalActivityDefaultedOffForAllUsers',
  'experimentalWslHostsDefaultedOn',
  'floatingTerminalCwdMigratedToAppWorkspace',
  'floatingTerminalDefaultedForAllUsers',
  'localAccountRuntimeDefaultedToAutoForAllUsers',
  'nativeChatAutoContinueAfterUsageLimitDefaultedOn',
  'nestedWorkerMaxDepthDefaultedToFour',
  'nonMacSearchKeybindingSeed',
  'orcaChatHistoryNoticeEligible',
  'pluginSystemDefaultedOn',
  'primarySelectionMiddleClickPasteDefaultedForLinux',
  'primarySelectionMiddleClickPasteDefaultedForTerminalDefaults',
  'searchKeybindingSeed',
  'sshRemoteCliControlExistingHostsMigrated',
  'tabSwitchKeybindingSeed',
  'terminalAllowOsc52ClipboardDefaultedOnForAllUsers',
  'terminalCursorStyleDefaultedToBlock',
  'terminalMacOptionAsAltMigrated',
  'terminalRightClickToPasteDefaultedForPlatform',
  'terminalTuiScrollSensitivityDefaultedToOne',
  'uiLanguagePortugueseMigrationApplied',
  'visibleTaskProvidersDefaultedForJira',
  'voiceDictationModeDefaultedToAuto'
]
