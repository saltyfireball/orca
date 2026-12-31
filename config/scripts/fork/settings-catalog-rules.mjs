// Fork settings catalog (FORK.md): the hand-kept half of the catalog. The type reader supplies
// every key, its value type and its doc comment; this file says which area a key belongs to
// and gives a description to the keys whose type has no doc comment.

/** Areas in the order `orca settings list` and `export` show them. First match wins. */
export const AREAS = [
  { id: 'terminal', title: 'Terminal', match: /^(terminal|floatingTerminal|primarySelection)/ },
  {
    id: 'editor',
    title: 'Editor and diffs',
    match:
      /^(editor|diff|markdown|richMarkdown|combinedDiff|codeFont|showGitIgnored|followSymlinked)/
  },
  {
    id: 'appearance',
    title: 'Appearance and window',
    match:
      /^(theme|appFont|appIcon|leftSidebar|rightSidebar|window|reduceVisual|uiLanguage|pluginAppTheme|pluginIconTheme|forkCustomAppTheme|forkAgentStateColors|show[A-Z]|compactWorktreeCards|minimizeToTray|confirmClose|ctrlTab|tabAuto|notifications$|localhostWorktreeLabels)/
  },
  // SLRM-2389: letters and the board are chat features.
  {
    id: 'chat',
    title: 'Native chat',
    match: /^(nativeChat|forkChat|forkCache|promptCache|forkLetters|forkBoard)/
  },
  // Two files, so neither generated file passes the 300 line lint limit.
  { id: 'fork', title: 'Fork features (A to L)', match: /^fork[A-L]/ },
  { id: 'fork-more', title: 'Fork features (M to Z)', match: /^fork/ },
  {
    id: 'agents',
    title: 'Agents and accounts',
    match:
      /^(agent|claude|codex|gemini|minimax|zcode|opencode|antigravity|active(Claude|Codex)|defaultTuiAgent|disabledTuiAgents|nestedWorker|orchestration|local(Account|Agent|Windows)|computerAwake|keepComputerAwake|skipCodex|dismissedSkill)/
  },
  {
    id: 'source-control',
    title: 'Source control and tasks',
    match:
      /^(sourceControl|commitMessageAi|branchPrefix|autoRename|github|gitlab|prBot|jira|defaultTask|visibleTask|defaultLinear|defaultRepo|refreshLocalBase|localBaseRef)/
  },
  {
    id: 'workspaces',
    title: 'Workspaces and worktrees',
    match:
      /^(workspaceDir|nestWorkspaces|newWorkspace|worktree|alwaysForceDelete|skipDelete|skipClose|hostSettingOverrides|activeRuntimeEnvironment|machineName|openInApplications)/
  },
  {
    id: 'browser',
    title: 'Browser',
    match: /^(browser|openLinks|desktopBrowser)/
  },
  {
    id: 'plugins',
    title: 'Plugins',
    match: /^(plugin|devPlugin|disabledPlugins|themeBeforePlugin)/
  },
  { id: 'mobile', title: 'Mobile and emulators', match: /^(mobile|android|experimentalMobile)/ },
  {
    id: 'network',
    title: 'Network, updates and privacy',
    match: /^(httpProxy|nodeDistMirror|electronHttp1|telemetry|updateDelay|sshRemote)/
  },
  { id: 'experimental', title: 'Experimental', match: /^experimental/ },
  { id: 'general', title: 'General', match: /./ }
]

export function areaOf(key) {
  return AREAS.find((area) => area.match.test(key)).id
}

/** Descriptions for keys whose type carries no doc comment. A key with neither fails the build. */
export const DESCRIPTIONS = {
  automaticAccountSwitchingByProvider:
    'Which providers automatic account switching covers while it is on: every one but those set to false here.',
  customAcpAgents:
    "Upstream's own custom ACP agents: a name, a command and its env per agent, which this computer runs for a chat.",
  customCliAgents:
    "Upstream's own custom terminal agents: a name, a command, its arguments and env per agent, which this computer runs in a terminal.",
  showBotsSection: 'Show the Bots section in the main sidebar; on unless false.',
  showThreadsSection: 'Show the Threads section in the main sidebar; off unless true.',
  threadRowDisplay:
    'What each thread row in the threads view shows: project badge, workspace and project name, agent icon, time and status.',
  agentHookAdmission:
    'Kept by Orca: whether this profile began under a build that asks before it installs agent hooks.',
  agentHookPrompt:
    'The whole-computer answer to installing agent hooks: never ask again, or install for every agent.',
  agentCliUpdateMode: 'How Orca updates installed agent CLIs: off, remind, or auto.',
  agentCliAutoUpdatePromptSeen:
    'Kept by Orca: the prompt to turn on agent CLI auto-update was shown.',
  wslRuntimeRetiredNoticeRepoIds:
    'Kept by Orca: the projects the retired WSL runtime notice was shown for.',
  editorKeybindings: "The editor's key bindings: default, or vim.",
  browserSuggestSignInImport:
    "Offer to import a site's login from another browser on its sign-in page; on unless false.",
  automaticAccountSwitching:
    'Per provider, switch to another saved account when one hits its usage limit.',
  automaticAccountSwitchHistory:
    'Kept by Orca: the automatic account switches made so far, per provider.',
  diffFileEncoding: 'Text encoding diffs read files in; utf8 by default.',
  diffGuessFileEncoding: "Guess each file's text encoding when showing its diff.",
  experimentalSharedCodexServersUserSet:
    'Set when shared Codex servers were turned off by hand, so the default stays off.',
  providerAccountOrder: 'The order saved accounts are tried in, per provider.',
  automaticUpdateMode: 'When Orca checks for and installs updates: off, notify, or auto.',
  activeClaudeManagedAccountId: 'The managed Claude account in use; null means the system login.',
  activeClaudeManagedAccountIdsByRuntime:
    'The managed Claude account in use for each local runtime (host and WSL).',
  activeCodexManagedAccountId: 'The managed Codex account in use; null means the system login.',
  activeCodexManagedAccountIdsByRuntime:
    'The managed Codex account in use for each local runtime (host and WSL).',
  agentLaunchChoices: 'Model, effort and mode picked per agent for new launches.',
  antigravityChatAuth: 'How Antigravity chat signs in; set through its account setup.',
  appFontFamily: 'Font family of the app interface; empty means the built-in font.',
  appIcon: 'Which app icon the dock or taskbar shows.',
  automaticUpdates: 'Download and install updates on their own; off by default.',
  botCodeWork: 'Who does the code work of every bot here: worker agents, or the bot itself.',
  botQuestions: 'Where every bot here asks its owner: as items under Needs you, or in the chat.',
  branchPrefix: 'Prefix for new branch names: the git user name, a custom text, or none.',
  branchPrefixCustom: 'The custom branch prefix used when branchPrefix is "custom".',
  claudeSubagentNavigationEnabled: 'Show Claude subagents as rows you can open.',
  combinedDiffFileTreeVisibleByDefault: 'Show the file tree when a combined diff opens.',
  diffDefaultView: 'Whether diffs open inline or side by side.',
  diffShowWhitespace: 'Show whitespace-only changes in diffs.',
  diffWordWrap: 'Wrap long lines in diffs.',
  wslBridgeRemovalNoticesDismissed: 'WSL bridge removal notices already dismissed.',
  wslMoveKeptEditsAnswered:
    'Kept by Orca: the unsaved texts a WSL move left behind that were opened again or dismissed.',
  wslDriveLegacyGitRepoIds:
    'Projects on a WSL drive from before WSL hosts, which keep the older Git handling.',
  automaticAccountSwitchHandledCuts:
    'Usage limit stops already acted on by automatic account switching, per provider.',
  automaticAccountSwitchFloors:
    'When a person last picked the host account or turned switching off, per provider.',
  accountCooldowns: 'Saved accounts resting after a usage limit, per provider, until a set time.',
  accountFallbackCooldowns:
    'Account rests Orca guessed because the usage limit named no reset, per provider.',
  pausedAccounts:
    'Saved accounts left out of automatic account switching, per provider, until resumed.',
  editorAutoSave: 'Save edited files without asking.',
  editorAutoSaveDelayMs: 'Milliseconds after the last edit before auto save writes the file.',
  editorFormatOnSave: 'Format a file when it is saved.',
  editorInsertFinalNewline: 'End saved files with a newline.',
  editorMinimapEnabled: 'Show the minimap in the editor.',
  experimentalMobile: 'Turn on the mobile companion features.',
  floatingTerminalNewTabMenuLayout:
    'Order and hidden items of the + menu in the floating terminal; unset keeps the default.',
  followSymlinkedDirectories: 'Follow symlinked folders in the file tree.',
  forkMemoryPauseLaunches: 'Pause queued agent launches while memory pressure is high.',
  forkMemoryPollSeconds: 'Seconds between memory readings.',
  forkMemoryWarnPressure: 'Memory pressure level that raises the warning.',
  forkMemoryWarnSwapGb: 'Swap in use, in GB, that raises the memory warning.',
  languagePackSuggestionShown: 'One-time marker that the language pack suggestion was shown.',
  leftSidebarTintColor: 'Tint color of the left sidebar.',
  leftSidebarTintOpacity: 'Strength of the left sidebar tint, from 0 to 1.',
  localAccountWslDistro: 'WSL distribution used for accounts when the account runtime is WSL.',
  localAgentWslDistro: 'WSL distribution agents run in when the agent runtime is WSL.',
  mobileEmulatorOpeningMode: 'Where a mobile emulator opens.',
  mobileEmulatorRecentDevices: 'Emulator devices opened recently, newest first.',
  nativeChatAppearance: 'Fonts, sizes and colors of native chat.',
  nestWorkspaces: 'Put each workspace in a folder named after its repo.',
  newTabMenuLayout: 'Order and hidden items of the + menu in the tab bar; unset keeps the default.',
  newWorkspaceSetupOnly: 'Open new workspaces with the setup step only, with no agent started.',
  notifications: 'Which events raise a notification and how.',
  refreshLocalBaseRefOnWorktreeCreate: 'Update the local base branch before a worktree is made.',
  showGitIgnoredFiles: 'Show files that git ignores in the file tree.',
  terminalActivePaneOpacity: 'Opacity of the focused terminal pane, from 0 to 1.',
  terminalBackgroundOpacity: 'Opacity of the terminal background, from 0 to 1.',
  terminalAnimateSplits: 'Animate terminal panes as they split and close.',
  terminalEqualizeSplits: 'Give terminal panes equal sizes when one is split off or closed.',
  terminalEqualizeSplitsNoticePending:
    'Kept by Orca: the notice about equal terminal pane sizes is still to be shown.',
  terminalCursorBlink: 'Blink the terminal cursor.',
  terminalCursorOpacity: 'Opacity of the terminal cursor, from 0 to 1.',
  terminalCursorStyle: 'Shape of the terminal cursor.',
  terminalCustomThemes: 'Terminal color themes you added.',
  terminalDividerColorDark: 'Color of the line between terminal panes in dark mode.',
  terminalDividerColorLight: 'Color of the line between terminal panes in light mode.',
  terminalDividerThicknessPx: 'Thickness in pixels of the line between terminal panes.',
  terminalDroppedImagesPreview: 'Show a preview of images dropped onto a terminal pane.',
  terminalFastScrollSensitivity: 'Scroll speed multiplier while the fast-scroll key is held.',
  terminalFocusFollowsMouse: 'Focus a terminal pane when the pointer moves over it.',
  terminalFontFamily: 'Font family of terminal text.',
  terminalFontSize: 'Font size of terminal text.',
  terminalFontWeight: 'Font weight of normal terminal text.',
  terminalFontWeightBold: 'Font weight of bold terminal text.',
  terminalInactivePaneOpacity: 'Opacity of terminal panes that are not focused, from 0 to 1.',
  terminalLineHeight: 'Line height of terminal text, as a multiple of the font size.',
  terminalMouseHideWhileTyping: 'Hide the pointer over a terminal while you type.',
  terminalPaddingX: 'Space in pixels left and right of terminal text.',
  terminalPaddingY: 'Space in pixels above and below terminal text.',
  terminalPaneOpacityTransitionMs: 'Milliseconds a pane takes to fade when focus moves.',
  terminalQuickCommands: 'Saved commands and prompts offered in the terminal quick menu.',
  terminalScrollSensitivity: 'Scroll speed multiplier in terminals.',
  terminalScrollbackRows: 'Rows of history each terminal keeps.',
  terminalThemeDark: 'Terminal color theme in dark mode.',
  terminalThemeLight: 'Terminal color theme in light mode.',
  terminalTuiScrollSensitivity: 'Scroll speed multiplier inside full-screen terminal apps.',
  terminalUseSeparateLightTheme: 'Use terminalThemeLight in light mode instead of one theme.',
  terminalWordSeparator: 'Characters that end a word when you double-click terminal text.',
  theme: 'App color mode: follow the system, light or dark.',
  uiLanguage: 'Language of the app interface.',
  uiLanguageBeforePlugin:
    'The built-in language in use before a language pack was picked; restored when the pack goes.',
  uiLanguagePortugueseMigrationApplied: 'One-time marker for the Portuguese language migration.',
  workspaceDir: 'Folder that holds new workspaces.',
  workspaceDirHistory: 'Workspace folders used before, so their worktrees stay listed.'
}
