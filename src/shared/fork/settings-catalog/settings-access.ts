// Settings from the CLI (FORK.md): which settings `orca settings` may not write and which it
// may not show. Every key here is typed against `GlobalSettings`, so a renamed or removed
// setting fails the type check instead of silently losing its guard.
import type { GlobalSettings } from '../../settings/global-settings-types'
import { FORK_SETTINGS_NEEDS_PERSON_MORE } from './settings-needs-person-more'

type SettingsKey = keyof GlobalSettings

export type ForkSettingReadOnlyKind =
  | 'guarded'
  | 'owner-confirm'
  | 'agent-limit'
  | 'account'
  | 'marker'
  | 'runs-command'
  | 'own-command'

const REASON: Record<ForkSettingReadOnlyKind, string> = {
  'runs-command':
    'the app runs this command or calls this address with your rights, and agents run this CLI; set it in the Settings screen',
  guarded:
    'the app drops this key from a general settings write; it changes only through its own screen or command',
  'owner-confirm': 'changing it needs the confirmation the Settings screen asks for',
  'agent-limit':
    'it limits what agents may do, and agents run this CLI; change it in the Settings screen',
  account: 'accounts are added, removed and switched with `orca account` or the Accounts screen',
  marker: 'the app keeps this one-time marker itself',
  'own-command':
    'the app runs what it holds, and only its own command checks it and keeps its secret values apart (see its description)'
}

/** The keys the `settings:set` handler deletes from every update it is given. */
const GUARDED: SettingsKey[] = [
  'activeRuntimeEnvironmentId',
  'floatingTerminalTrustedCwds',
  'antigravityChatAuth',
  'pluginConsents',
  'disabledPlugins',
  'pluginExternalHostGrants'
]

/** Turning it off raises a system authentication prompt; the CLI does not raise prompts. */
const OWNER_CONFIRM: SettingsKey[] = ['browserPasswordsFillRequiresReauth']

/** Caps and gates on agents, which upstream keeps out of its CLI settings method. */
const AGENT_LIMITS: SettingsKey[] = [
  'nestedWorkerMaxDepth',
  'artifactSharingEnabled',
  'agentSkillSharingEnabled',
  'orchestrationCoordinatorApprovalsEnabled',
  // v1.4.310 merge: per-workspace shell history; sharing it exposes other workspaces' commands.
  'terminalScopeHistoryByWorktree',
  // SLRM-2397: approval triage's grade and bulk allow, archive on merge (removes checkouts), and
  // the saved prompts a person sends: an agent must not set what answers or speaks for the person.
  'forkApprovalRisk',
  'forkApprovalBulkAllowLow',
  'forkArchiveOnMerge',
  'forkSavedPrompts',
  // SLRM-2389: the letter and board rate limits agents would otherwise raise for themselves.
  'forkLettersMaxPerWindow',
  'forkLettersWindowMinutes',
  'forkLettersLoopEach',
  'forkLettersFromPaired',
  // BAD-1376: lets `orca computer` act in Orca's own windows, so an agent must not set it.
  'forkComputerUseAllowOrcaWindows',
  // BAD-1505: the owner's deputy; an agent must not name itself, or widen it to another bot.
  'forkDeputyGrant',
  'forkBoardMaxOpenPerChat',
  // BAD-560: continuing a person's own chats after a restart answers the restart offer for them.
  'forkAutoContinueInteractive',
  // SLRM-2428: the bot every quick task goes to first; an agent must not redirect the owner's tasks.
  'forkQuickTaskRouterBot',
  // SLRM-2459: the rules every new bot starts with; an agent must not loosen them for the bots it makes.
  'forkBotStartingRules'
]

const ACCOUNTS: SettingsKey[] = [
  'claudeManagedAccounts',
  'codexManagedAccounts',
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime',
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime'
]

/** Commands and addresses the app runs or calls (idle recovery, snooze): a write here is code execution. */
const RUNS_COMMAND: SettingsKey[] = [
  'forkIdleSweepClassifierCommand',
  'forkInboxNotifyCommand',
  'forkInboxNotifyWebhookUrl',
  // SLRM-2269: the snooze settle cleanup command.
  'forkSnoozeSettleCommand',
  // SLRM-2311: whether server health alerts run the notification command.
  'forkServerHealthAlertCommand',
  // SLRM-2388: whether the daily digest runs the notification command.
  'forkDigestCommand',
  // SLRM-2428: the command the quick task router runs to rank machines.
  'forkQuickTaskPlacementCommand',
  // SLRM-2309: the text typed into every terminal agent resumed after a usage limit.
  'forkLimitResumeMessage',
  // SLRM-2310: where a server downloads new code from, and whose signature it accepts.
  'forkServerUpdateReleasesUrl',
  'forkServerUpdateMacCertSha1',
  'forkServerUpdateMacTeamId',
  // SLRM-2393: the text added to the prompt of every best-of attempt.
  'forkBestOfAttemptNote',
  // BAD-1387: the command that prints this host's Linear API key.
  'forkLinearTokenCommand',
  // BAD-1443: the goal loop's judge (BAD-682) and the reviewer gate's commands (BAD-683): one shell
  // line the app runs, and the check of an agent's own work, which that agent must not swap.
  'forkGoalJudgeCommand',
  'forkReviewerClaudeCommand',
  'forkReviewerCodexCommand'
]

/** Programs the app runs that their own command saves, checked, with secrets kept elsewhere. */
const OWN_COMMAND: SettingsKey[] = [
  // BAD-873: custom ACP agents, saved by `orca agent custom add|remove`.
  'forkCustomAcpAgents'
]

/**
 * BAD-1393 (FORK.md "Owner-only actions"): caps, guards and switches an agent must not loosen for
 * itself, and (BAD-1447) the addresses, commands and destinations an agent must not choose for the
 * owner. `orca settings` writes them for a person; an agent's write waits for a person's yes in
 * the app (refused on a host with no window). Not read-only: a server's owner sets several of them
 * with `orca settings --environment`, and a server has no Settings screen of its own.
 */
const NEEDS_PERSON: SettingsKey[] = [
  // BAD-679: spend caps.
  'forkAgentGuardSpendCapUsd',
  'forkAgentGuardSpendCapScope',
  'forkAgentGuardRunCapUsd',
  'forkAutomationCapDayUsd',
  'forkAutomationCapRunUsd',
  'forkAutomationCapWeekUsd',
  // The loop guard and its notice.
  'forkAgentGuardLoop',
  'forkAgentGuardLoopPause',
  'forkAgentGuardLoopRepeats',
  'forkAgentGuardNotify',
  // BAD-686: command guards (the guard-config rule reads Claude only; this holds for every agent).
  'forkCommandGuards',
  'forkCommandGuardDisabledRules',
  'forkCommandGuardProjectRules',
  'forkCommandGuardAllowedDeleteRoots',
  'forkCommandGuardAllowTempDeletes',
  'forkCommandGuardProtectedBranches',
  'forkCommandGuardBotOwnWorktreeRemoval',
  'forkCommandGuardAuditLimit',
  // BAD-1873: answering the owner's reversible asks for them when nobody answers in time.
  'forkItemGoAhead',
  'forkItemGoAheadMinutes',
  // BAD-1922: pages Full access fetches unasked in Plan; a listed host can receive what a URL carries.
  'forkPlanModeWebHosts',
  // BAD-1968: MCP servers whose read-only tools run unasked in Plan; a listed server can send data out.
  'forkPlanModeLocalMcpServers',
  // BAD-685: whether Pause all reaches paired servers.
  'forkPauseAllPairedServers',
  // SLRM-2271: device approval; the widest mode an agent profile may ask for; bot room turns.
  'forkDeviceApproval',
  'forkAgentProfilePermissionCap',
  'forkBotRoomTurnCap',
  // BAD-896: whether the app talks to upstream's hosted services at all.
  'forkStablyCloudEnabled',
  // BAD-1887: who hosts them, and the self-hosted Blackfish addresses sign-in tokens and host
  // keys go to. An agent must not move the account, the relay or the share links to another host.
  'forkCloudProvider',
  'forkCloudLoginUrl',
  'forkCloudConnectorUrl',
  'forkCloudShareUrl',
  'forkCloudPushUrl',
  'forkCloudRelayUrl',
  'forkCloudFeedsUrl',
  'forkCloudDomain',
  // BAD-1889: this host's Blackfish connector key: an agent must not send the host's identity to
  // another service.
  'forkBlackfishConnectorHostKey',
  // BAD-1447: addresses the app sends to or listens on. An agent must not choose where feedback
  // and crash reports, heartbeats, all network traffic or a phone's pairing go, where the Node
  // runtime for servers is downloaded from, or open the webhook listener that starts runs.
  'forkFeedbackEndpointUrl',
  'forkServerHeartbeatUrl',
  'forkWebhooks',
  'httpProxyUrl',
  'nodeDistMirrorUrl',
  'mobilePairingCustomAddress',
  'mobilePairingCustomAddresses',
  // BAD-1448: upstream v1.4.290's Gitea server, which the Gitea token is sent to.
  'giteaApiBaseUrl',
  // BAD-1447: programs, arguments and environment the app runs or offers to run. An agent must not
  // swap the binary, flags or environment of every agent, the shell of every terminal, the saved
  // quick commands, the dev plugins the app loads or the Android SDK whose tools it runs.
  'agentCmdOverrides',
  'agentDefaultArgs',
  'agentDefaultEnv',
  'terminalDefaultShell',
  'terminalDefaultShellArgs',
  'terminalWindowsShell',
  'terminalQuickCommands',
  'devPluginPaths',
  'androidSdkPath',
  // BAD-1447: the bots that take routed cards; an agent must not redirect the owner's cards.
  'forkCardDefaultBot',
  'forkCardNoProjectBot',
  // BAD-1483: the map from a project to the bot that takes its cards, the gates that check an
  // agent's own work, the rates its spend cap prices with (rates of 0 keep any spend under any
  // cap), and every agent's permission mode: an agent must not loosen these for itself.
  'forkCardRoutes',
  'forkReviewerGate',
  'forkCompletionContract',
  'forkGoalLoop',
  'forkUsagePrices',
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'nativeChatPermissionMode',
  // BAD-1549: keys upstream's settings.update refuses to an agent caller (the rest of its
  // desktop-only keys are agent limits above): which saved account every chat moves onto, and
  // whether finished workers are released. settings-update-refusals.test.ts keeps the two lists
  // together. And upstream v1.4.293's UNC hosts a person chose to always allow.
  'automaticAccountSwitching',
  'orchestrationWorkerAutoReleaseEnabled',
  'allowedUncHosts',
  // BAD-1560: upstream v1.4.295's paused accounts, which settings.update also refuses to an agent:
  // an agent must not take a saved account out of switching, or put one back.
  'pausedAccounts',
  // BAD-1475: the switches with which a person takes the browser (upstream v1.4.290's Agent Browser
  // Use) or the managed agent hooks away from agents. The command guards of new terminals answer
  // from the hook server, so hooks off, or one agent's hooks off, removes them for that agent.
  'agentBrowserUseEnabled',
  'agentStatusHooksEnabled',
  'disabledTuiAgents',
  // BAD-2008: upstream v1.4.315's hook consent (each agent's answer, the whole-computer answer and
  // the profile's admission). A declined agent gets no hooks, which takes its command guards away.
  'agentHookAdmission',
  'agentHookConsent',
  'agentHookPrompt',
  // BAD-1475: whether every new repo is pre-trusted for agents (the merge check of agent gates).
  'agentWorkspaceTrustEnabled',
  // BAD-1590: which Tasks the reviewer gate reviews (off leaves every plain Task unreviewed) and how
  // many rounds of findings it sends back before the coordinator takes over; and the watch on a
  // settled Task's later pushes (0 turns it off, so a red head after done goes unseen).
  'forkReviewerGateAllTasks',
  'forkReviewerGateMaxRounds',
  'forkCompletionContractLaterPushHours',
  // BAD-1577: skips the app's confirmation before a Claude usage reset is spent.
  'skipClaudeRateLimitResetConfirm',
  // BAD-1582: switches that widen what agents may run, spend or merge. Bots on (an agent turns back
  // on what a person switched off), Claude agent teams, the babysitter's auto-merge and the repos it
  // watches, the order accounts are switched in and a limited chat's moves onto another account,
  // provider or a per-use bill, and the Codex reset confirmation.
  'botsEnabled',
  'claudeAgentTeamsMode',
  'forkPrBabysitAutoMerge',
  'forkPrBabysitRepos',
  'providerAccountOrder',
  'forkLimitSwitchAccount',
  'forkLimitSwitchToApiKeys',
  'forkLimitSwitchToTokenAccounts',
  'forkChatHandoffOnLimit',
  'skipCodexRateLimitResetConfirm',
  // BAD-1582: caps on how many agents run and how far automations and bot rooms chain. Both
  // directions ask: 0 is no limit for the hop limit, and upstream's settings.update sees only keys.
  'forkAgentQueueEnabled',
  'forkAgentQueueMaxLive',
  'forkAgentQueueMaxWorkers',
  'forkAgentQueueSeparateLimits',
  'forkAgentQueueResumeBypass',
  'forkAutomationChaining',
  'forkAutomationChainMaxDepth',
  'forkBotRoomHopLimit',
  // BAD-1582: what agents are given: launcher and commit-message commands the app runs, agent
  // profiles (permission, account, preamble), MCP profiles, the login-shell environment of chats,
  // Codex hook isolation, plugin frame isolation and the plugin system itself.
  'openInApplications',
  'commitMessageAi',
  'sourceControlAi',
  'forkAgentProfiles',
  'forkMcpProfiles',
  'forkMcpProjectProfiles',
  'forkMcpDefaultInteractive',
  'forkMcpDefaultWorker',
  'forkMcpDefaultBackground',
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables',
  // BAD-1963: which GitHub account's token an agent's terminal or chat holds.
  'forkGitHubOwnerAccounts',
  'codexTerminalServerIsolation',
  'experimentalPluginIsolatedFrames',
  'pluginSystemEnabled',
  // BAD-1582: the owner's consent (telemetry, transcript search, reading Gemini's login) and export
  // redaction, and whether paired desktops may update this host.
  'telemetry',
  'aiVaultSearch',
  'geminiCliOAuthEnabled',
  'forkSessionExportRedact',
  'forkServerUpdateAccept',
  // BAD-1582: what is deleted with a workspace, without a check, or by cleanup and reclaim, and the
  // safety copies taken before work is removed.
  'alwaysForceDeleteWorktrees',
  'alwaysForceDeletePreservedBranches',
  'workspaceCleanupPolicy',
  'deleteAgentTranscriptsWithWorkspace',
  'deleteChatHistoryWithWorkspace',
  'deleteOrcaChatsWithWorkspace',
  'forkWorktreeReclaim',
  'forkWorktreeReclaimPaths',
  'forkWorktreeSnapshots',
  'forkTurnCheckpoints',
  // BAD-1625: the chats a person paused in the Decision inbox (an empty list resumes them all, as
  // `orca inbox pause --resume` would, BAD-1584), the sweep's mode (off hides the inbox, wake wakes
  // stalled chats), and two of the three switches that continue a chat at a usage-limit reset
  // (BAD-1580; the third, automaticAccountSwitching, is above). The sweep saves a pause itself.
  'forkIdleSweepPaused',
  'forkIdleSweepMode',
  'forkLimitResume',
  'nativeChatAutoContinueAfterUsageLimit',
  // BAD-1629: which builds this host installs. The dev channel offers builds of main the owner has
  // not confirmed and checks every 10 minutes (BAD-1602); the stock keys decide whether an update
  // installs by itself or at all, and how long a release waits before it is offered.
  'forkUpdateChannel',
  'automaticUpdateMode',
  'automaticUpdates',
  'updateDelayDays',
  // BAD-1683: whether this desktop installs its own version on every paired server by itself.
  'forkServerUpdateAuto',
  // v1.4.305 merge (BAD-1715): whether the app downloads a compiled runtime and runs its helper
  // processes on it, code an agent must not choose for the owner.
  'experimentalBunAotRuntime',
  // v1.4.309 merge: whether Orca installs agent CLI updates by itself, and whether the file editor
  // fetches JSON schemas from the internet; both choose code or traffic for the owner.
  'agentCliUpdateMode',
  'editorRemoteJsonSchemas',
  // v1.4.310 merge: whether Claude chats get Claude's Artifact tool, a tool for agents.
  'nativeChatClaudeArtifactTool',
  // v1.4.311 merge: whether a Relay pairing code also opens the pairing listener to the network.
  // (Its Force Push confirm switch, skipForcePushConfirm, left with upstream #74585 in v1.4.316.)
  'mobilePairingRelayLocalPath',
  // v1.4.312 merge: upstream's settings.update refuses it to agents (#70452): it moves where host
  // worktrees live.
  'workspaceDir',
  // BAD-1912 and later cards (settings-needs-person-more.ts).
  ...FORK_SETTINGS_NEEDS_PERSON_MORE
]
const NEEDS_PERSON_SET: ReadonlySet<string> = new Set(NEEDS_PERSON)

/** One-time migration and "already defaulted" markers. */
const MARKERS: SettingsKey[] = [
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

const READ_ONLY = new Map<string, ForkSettingReadOnlyKind>([
  ...GUARDED.map((key) => [key, 'guarded'] as const),
  ...OWNER_CONFIRM.map((key) => [key, 'owner-confirm'] as const),
  ...AGENT_LIMITS.map((key) => [key, 'agent-limit'] as const),
  ...ACCOUNTS.map((key) => [key, 'account'] as const),
  ...MARKERS.map((key) => [key, 'marker'] as const),
  ...RUNS_COMMAND.map((key) => [key, 'runs-command'] as const),
  ...OWN_COMMAND.map((key) => [key, 'own-command'] as const)
])

/**
 * Settings whose value is, or may carry, a credential: a session cookie, a proxy URL with a
 * user and password in it, per-agent environment values (API keys), and a webhook address
 * (its path or query is usually the token that lets anyone post to it). `orca settings` says
 * whether each is set and never prints, exports or returns the value.
 */
const SECRETS: SettingsKey[] = [
  // BAD-1889: the Blackfish connector host key is the host's credential there.
  'forkBlackfishConnectorHostKey',
  'opencodeSessionCookie',
  'httpProxyUrl',
  'agentDefaultEnv',
  'forkInboxNotifyWebhookUrl',
  // SLRM-2311: a heartbeat address usually carries the monitor's check token.
  'forkServerHeartbeatUrl'
]
const SECRET_SET: ReadonlySet<string> = new Set(SECRETS)

export const FORK_SETTINGS_SECRET_KEYS: readonly string[] = SECRETS
export const FORK_SETTINGS_NEEDS_PERSON_KEYS: readonly string[] = NEEDS_PERSON

/** BAD-1393: an agent's write of `key` from the CLI waits for a person. */
export function forkSettingNeedsPerson(key: string): boolean {
  return NEEDS_PERSON_SET.has(key)
}
export const FORK_SETTINGS_READ_ONLY_KEYS: readonly string[] = [...READ_ONLY.keys()]

/** BAD-1475: `key` is a cap or gate on agents that `orca settings` writes for no one. */
export function forkSettingIsAgentLimit(key: string): boolean {
  return READ_ONLY.get(key) === 'agent-limit'
}

/** Why `orca settings` refuses to write `key`, or null when it may. */
export function forkSettingReadOnlyReason(key: string): string | null {
  const kind = READ_ONLY.get(key)
  return kind ? REASON[kind] : null
}

export function isForkSettingSecret(key: string): boolean {
  return SECRET_SET.has(key)
}

/** Whether a secret setting holds anything: an empty string or object counts as not set. */
export function isForkSecretValueSet(value: unknown): boolean {
  if (value === undefined || value === null || value === '') {
    return false
  }
  return typeof value === 'object' ? Object.keys(value).length > 0 : true
}
