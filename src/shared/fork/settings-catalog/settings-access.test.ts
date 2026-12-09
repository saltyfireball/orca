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
