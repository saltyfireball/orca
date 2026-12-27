// FORK.md "Owner-only actions need a person" (BAD-1582): every key of the settings catalog is in
// NEEDS_PERSON, a read-only list, or the reviewed-writable list with its reason, and in only one, so
// a new key from a fork card or an upstream merge fails here until someone classifies it.
import { describe, expect, it } from 'vitest'
import { forkSettingEntries } from './settings-catalog'
import {
  FORK_SETTINGS_NEEDS_PERSON_KEYS,
  FORK_SETTINGS_READ_ONLY_KEYS,
  forkSettingNeedsPerson,
  forkSettingReadOnlyReason
} from './settings-access'
import { FORK_SETTINGS_REVIEWED_WRITABLE } from './settings-reviewed-writable'
import { HOST_OWNED_SETTING_KEYS } from '../../settings/host-owned-settings'

const reviewed = FORK_SETTINGS_REVIEWED_WRITABLE.flatMap((group) => group.keys as string[])

describe('every settings key is classified (BAD-1582)', () => {
  it('puts every catalog key in a person, read-only or reviewed-writable list', () => {
    const classified = new Set([
      ...FORK_SETTINGS_NEEDS_PERSON_KEYS,
      ...FORK_SETTINGS_READ_ONLY_KEYS,
      ...reviewed
    ])
    const missing = forkSettingEntries()
      .map((entry) => entry.key)
      .filter((key) => !classified.has(key))
    expect(
      missing,
      'classify these in settings-access.ts or settings-reviewed-writable.ts'
    ).toEqual([])
  })

  it('puts each key in exactly one list', () => {
    const all = [...FORK_SETTINGS_NEEDS_PERSON_KEYS, ...FORK_SETTINGS_READ_ONLY_KEYS, ...reviewed]
    expect(all.filter((key, index) => all.indexOf(key) !== index)).toEqual([])
  })

  it('gives every reviewed group a reason', () => {
    for (const group of FORK_SETTINGS_REVIEWED_WRITABLE) {
      expect(group.reason.length, group.keys.join(', ')).toBeGreaterThan(20)
      expect(group.keys.length).toBeGreaterThan(0)
    }
  })
})

describe('keys that widen what agents may run, spend or merge need a person', () => {
  it.each([
    // BAD-1483: gate switches, prices, permission modes and card routes.
    'forkUsagePrices',
    'forkReviewerGate',
    'forkCompletionContract',
    'forkGoalLoop',
    'agentPermissionDefault',
    'agentPermissionOverrides',
    'nativeChatPermissionMode',
    'forkCardRoutes',
    // BAD-1475: the browser and agent hooks switches.
    'agentBrowserUseEnabled',
    'agentStatusHooksEnabled',
    'disabledTuiAgents',
    // BAD-1590: the reviewer gate's scope.
    'forkReviewerGateAllTasks',
    'forkReviewerGateMaxRounds',
    'forkCompletionContractLaterPushHours',
    // BAD-1577 and BAD-1582: reset confirmations, bots, teams, auto-merge, billing and account order.
    'skipClaudeRateLimitResetConfirm',
    'skipCodexRateLimitResetConfirm',
    'botsEnabled',
    'claudeAgentTeamsMode',
    'forkPrBabysitAutoMerge',
    'forkLimitSwitchToApiKeys',
    'providerAccountOrder',
    // BAD-1582: the caps.
    'forkAgentQueueMaxLive',
    'forkAutomationChainMaxDepth',
    'forkBotRoomHopLimit',
    // BAD-1625: the paused chats, the sweep's mode and the usage-limit resume.
    'forkIdleSweepPaused',
    'forkIdleSweepMode',
    'forkLimitResume',
    'nativeChatAutoContinueAfterUsageLimit',
    // BAD-1629: which builds this host installs, whether by itself, and when.
    'forkUpdateChannel',
    'automaticUpdateMode',
    'automaticUpdates',
    'updateDelayDays'
  ])('%s', (key) => {
    expect(forkSettingNeedsPerson(key)).toBe(true)
    expect(forkSettingReadOnlyReason(key)).toBeNull()
  })
})

// BAD-1998: upstream keeps these settings on the host that acts on them (HostOwnedSettingsSchema),
// so each changes what that host does for every client: who it asks, what it starts or spends.
// One that is reviewed-writable for an agent is named here after someone judged it; a new
// host-owned key from an upstream merge fails until it is either moved to NEEDS_PERSON (or a
// read-only list) or added here with the reason it widens nothing.
const NAMES = 'where and under what name new work and branches go, not what an agent may do'
const LOOK = 'how the host shows chats and terminals to the person reading them'
const HOST_OWNED_REVIEWED: Record<string, string> = {
  branchPrefix: NAMES,
  branchPrefixCustom: NAMES,
  nestWorkspaces: NAMES,
  refreshLocalBaseRefOnWorktreeCreate: 'whether a new workspace starts from a freshly fetched base',
  localBaseRefSuggestionDismissed: 'a dismissed notice',
  codexShareHistoryAcrossAccounts: "which saved Codex account's history a chat may read back",
  nativeChatAutoName: LOOK,
  antigravityChatNaming: LOOK,
  nativeChatIdleStopMinutes: 'when an idle chat is stopped; stopping spends nothing',
  nativeChatIdleCompaction:
    'compacts an idle chat before its cache goes cold, saving the rewrite its next turn would pay, and holds under Pause all (BAD-1546)',
  experimentalShallowCloneRepack:
    "repacks the host's shallow clones with git; loses no data and spends nothing",
  agentDefaultSurface: 'whether a launch opens as a chat or a terminal',
  terminalThemeDark: LOOK,
  terminalThemeLight: LOOK,
  terminalUseSeparateLightTheme: LOOK,
  antigravityGoogleSignIn: 'retired upstream; still accepted from older clients',
  antigravityServerAutoUpdateEnabled:
    'no launch spec reads it (managedRuntimeUpdatesAllowed has no implementation); kept for older clients'
}
const HOST_OWNED_REVIEWED_WRITABLE = Object.keys(HOST_OWNED_REVIEWED)

describe('host-owned settings an agent may write alone are each judged (BAD-1998)', () => {
  it('lists every reviewed-writable key upstream marks host-owned', () => {
    const reviewedSet = new Set(reviewed)
    const unjudged = HOST_OWNED_SETTING_KEYS.filter(
      (key) => reviewedSet.has(key) && !HOST_OWNED_REVIEWED_WRITABLE.includes(key)
    )
    expect(
      unjudged,
      'move these to NEEDS_PERSON, or judge them in HOST_OWNED_REVIEWED_WRITABLE'
    ).toEqual([])
  })

  it('names no key that is not host-owned and reviewed-writable', () => {
    const hostOwned: ReadonlySet<string> = new Set(HOST_OWNED_SETTING_KEYS)
    expect(
      HOST_OWNED_REVIEWED_WRITABLE.filter((key) => !hostOwned.has(key) || !reviewed.includes(key))
    ).toEqual([])
  })

  it.each(['experimentalSlackQuestionCards', 'nativeChatBackgroundCompaction'])(
    '%s needs a person',
    (key) => {
      expect(forkSettingNeedsPerson(key)).toBe(true)
      expect(forkSettingReadOnlyReason(key)).toBeNull()
    }
  )
})

describe('key bindings need a person (BAD-2017)', () => {
  it.each(['keybindings', 'editorKeybindings'])('%s', (key) => {
    expect(forkSettingNeedsPerson(key)).toBe(true)
    expect(forkSettingReadOnlyReason(key)).toBeNull()
  })

  it('leaves no setting with a key binding in its name writable by an agent alone', () => {
    const writable = forkSettingEntries()
      .map((entry) => entry.key)
      .filter((key) => /keybinding/i.test(key))
      .filter((key) => !forkSettingNeedsPerson(key) && forkSettingReadOnlyReason(key) === null)
    expect(writable).toEqual([])
  })
})
